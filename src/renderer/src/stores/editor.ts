// 编辑器状态：录制数据、工程（project.json 内容）、播放状态，以及所有修改工程的 action。
// 界面和时间轴（T6b）都通过这里的 action 改工程；每个会改工程的 action 都会 revision++；与上次保存时的 revision 不同就是「有未保存改动」。
import { t } from '../i18n'
import { computed, ref, shallowRef } from 'vue'
import { defineStore } from 'pinia'
import {
  buildCameraTrack,
  buildCursorTrack,
  createProject,
  cursorTrackOptions,
  parseCursorJsonl,
  parseProject,
  recordingDuration
} from '@core/index'
import type {
  BackgroundSettings,
  CursorSettings,
  FrameSettings,
  Project,
  RecordingMeta,
  Telemetry,
  ZoomRegion
} from '@core/types'
import type { CompositorStyle } from '../compositor'
import { loadWallpaperDataUrl } from '../editor/wallpaper'
import type { Playback } from '../editor/playback'

/** 缩放片段最短时长（秒），handoff §3.5 */
export const MIN_ZOOM_SECONDS = 1.0
/** 裁剪后最短有效时长（秒），handoff §3.7 */
export const MIN_TRIM_SECONDS = 1.0
/** 「添加缩放」新片段的默认时长（秒） */
export const NEW_ZOOM_SECONDS = 2.0
export const ZOOM_SCALE_RANGE = { min: 1.2, max: 3.0, step: 0.1, default: 2.0 } as const

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
const round1 = (v: number): number => Math.round(v * 10) / 10

/** 片段 id 里下一个可用的 manual-N */
function nextManualId(zooms: ZoomRegion[]): string {
  const used = new Set(zooms.map((z) => z.id))
  for (let n = 1; ; n++) if (!used.has(`manual-${n}`)) return `manual-${n}`
}

/**
 * 在 [lo, hi] 范围内为新片段找位置：优先从 from 开始；起点落在已有片段里就挪到它后面；
 * 终点不越过下一个片段；放不下（不足 MIN_ZOOM_SECONDS）时从 from 往前找空隙。找不到返回 null。
 */
export function findFreeZoomSlot(
  zooms: ZoomRegion[],
  from: number,
  lo: number,
  hi: number,
  length = NEW_ZOOM_SECONDS
): { start: number; end: number } | null {
  const sorted = [...zooms].sort((a, b) => a.start - b.start)
  // 空隙列表：相邻片段之间（含两端）
  const gaps: { s: number; e: number }[] = []
  let cursor = lo
  for (const z of sorted) {
    if (z.start > cursor) gaps.push({ s: cursor, e: Math.min(z.start, hi) })
    cursor = Math.max(cursor, z.end)
  }
  if (cursor < hi) gaps.push({ s: cursor, e: hi })
  const usable = gaps.filter((g) => g.e - g.s >= MIN_ZOOM_SECONDS - 1e-9)
  if (usable.length === 0) return null
  // 先找包含 from（或在 from 之后最近）的空隙，否则取离 from 最近的
  const after = usable.find((g) => g.e > from + MIN_ZOOM_SECONDS - 1e-9)
  const gap =
    after ??
    usable.reduce((best, g) => (Math.abs(g.e - from) < Math.abs(best.e - from) ? g : best), usable[0])
  const start = clamp(from, gap.s, gap.e - MIN_ZOOM_SECONDS)
  return { start, end: Math.min(start + length, gap.e) }
}

export type ZoomPatch = Partial<Pick<ZoomRegion, 'start' | 'end' | 'scale' | 'focus'>>

export const useEditorStore = defineStore('editor', () => {
  const dir = ref('')
  const meta = shallowRef<RecordingMeta | null>(null)
  const telemetry = shallowRef<Telemetry | null>(null)
  const cursorText = shallowRef('')
  const project = ref<Project | null>(null)
  /** 当前时间：源视频时间（秒），不是相对裁剪起点 */
  const currentTime = ref(0)
  const playing = ref(false)
  const selectedZoomId = ref<string | null>(null)
  const loading = ref(true)
  const error = ref<string | null>(null)
  /** 预览已出第一帧 */
  const previewReady = ref(false)
  /** 每次修改工程 +1 */
  const revision = ref(0)
  /** 上次保存（或打开）时的 revision */
  const savedRevision = ref(0)
  /** 有未保存的改动 */
  const dirty = computed(() => revision.value !== savedRevision.value)
  /** 本次已保存过或已成功导出过（决定新录制关闭时要不要问「保存 / 删除」） */
  const persisted = ref(false)
  /** 壁纸 id → data URL（加载完成后才能交给合成器） */
  const wallpaperData = ref<Record<string, string>>({})

  let controller: Playback | null = null

  // ---- 派生 ----

  const frameW = computed(() => meta.value?.sizePixels.w ?? 0)
  const frameH = computed(() => meta.value?.sizePixels.h ?? 0)
  const duration = computed(() =>
    meta.value && telemetry.value ? recordingDuration(meta.value, telemetry.value) : 0
  )
  const trim = computed(() => project.value?.trim ?? { start: 0, end: 0 })
  /** 裁剪后的总时长 */
  const trimDuration = computed(() => Math.max(0, trim.value.end - trim.value.start))
  /** 当前时间相对裁剪起点（显示用，夹在 0..总时长） */
  const relativeTime = computed(() => clamp(currentTime.value - trim.value.start, 0, trimDuration.value))

  // 光标轨迹：只依赖录制数据、「平滑」和「静止时隐藏」；镜头：只依赖缩放片段、光标轨迹、画面尺寸、时长。
  // 与导出（exporter.ts）使用同样的构建函数和参数；trim 不影响镜头模拟（镜头始终从 0 起算），所以不放进依赖。
  const cursorTrack = computed(() =>
    telemetry.value && project.value && meta.value
      ? buildCursorTrack(
          telemetry.value.samples,
          cursorTrackOptions(telemetry.value, project.value.cursor, meta.value)
        )
      : null
  )
  const cameraTrack = computed(() =>
    project.value && cursorTrack.value && meta.value
      ? buildCameraTrack({
          zooms: project.value.zooms,
          cursor: cursorTrack.value,
          keys: telemetry.value?.keys,
          frameW: frameW.value,
          frameH: frameH.value,
          duration: duration.value
        })
      : null
  )

  const selectedZoom = computed(() => project.value?.zooms.find((z) => z.id === selectedZoomId.value) ?? null)

  /** 合成器的样式：壁纸用 data URL 代替 id（加载完成前先画黑底） */
  const compositorStyle = computed<CompositorStyle | null>(() => {
    const p = project.value
    if (!p) return null
    let background: BackgroundSettings = p.background
    if (background.type === 'wallpaper') {
      background = { type: 'wallpaper', value: wallpaperData.value[background.value] ?? '' }
    }
    return { background, frame: p.frame, cursor: p.cursor }
  })

  // ---- 打开 ----

  function wallpaperNeeded(): void {
    const bg = project.value?.background
    if (!bg || bg.type !== 'wallpaper' || wallpaperData.value[bg.value]) return
    const id = bg.value
    loadWallpaperDataUrl(id)
      .then((url) => {
        wallpaperData.value = { ...wallpaperData.value, [id]: url }
      })
      .catch(() => undefined) // 壁纸读不到：保持黑底，不影响编辑
  }

  async function open(recordingDir: string): Promise<void> {
    dir.value = recordingDir
    loading.value = true
    error.value = null
    previewReady.value = false
    try {
      if (!recordingDir) throw new Error(t('没有指定录制目录'))
      const loaded = await window.api.project.load(recordingDir)
      const m = loaded.meta as RecordingMeta
      const tele = parseCursorJsonl(loaded.cursorText)
      let p: Project
      if (loaded.project) p = parseProject(loaded.project)
      else {
        p = createProject(m, tele) // 只在内存里：保存（⌘S）时才写 project.json
      }
      meta.value = m
      telemetry.value = tele
      cursorText.value = loaded.cursorText
      project.value = p
      savedRevision.value = revision.value
      persisted.value = false
      currentTime.value = p.trim.start
      selectedZoomId.value = null
      wallpaperNeeded()
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  function fail(reason: string): void {
    error.value = reason
  }

  // ---- 播放（由 PreviewStage 挂上控制器）----

  function attachPlayback(c: Playback | null): void {
    controller = c
  }
  function setTime(t: number): void {
    currentTime.value = t
  }
  function setPlaying(p: boolean): void {
    playing.value = p
  }
  const play = (): Promise<void> => controller?.play() ?? Promise.resolve()
  const pause = (): void => controller?.pause()
  const toggle = (): Promise<void> => controller?.toggle() ?? Promise.resolve()
  const seek = (t: number): Promise<void> => controller?.seek(t) ?? Promise.resolve()
  const playbackStats = (): { frames: number; playingMs: number; fps: number } =>
    controller?.stats() ?? { frames: 0, playingMs: 0, fps: 0 }

  // ---- 修改工程 ----

  function touch(): void {
    revision.value++
  }

  function selectZoom(id: string | null): void {
    selectedZoomId.value = id !== null && project.value?.zooms.some((z) => z.id === id) ? id : null
  }

  /**
   * 改缩放片段（时间范围 / 倍数 / 焦点）。任何改动都把 origin 改为 'manual'。
   * 时间范围：不越过相邻片段、不出 [0, 录制时长]、不短于 MIN_ZOOM_SECONDS；空隙放不下时不改起止。
   */
  function updateZoom(id: string, patch: ZoomPatch): void {
    const p = project.value
    const z = p?.zooms.find((x) => x.id === id)
    if (!p || !z) return
    const others = p.zooms.filter((x) => x.id !== id)
    const lo = Math.max(0, ...others.filter((x) => x.start < z.start).map((x) => x.end))
    const hi = Math.min(duration.value, ...others.filter((x) => x.start > z.start).map((x) => x.start))
    // 空隙放不下最短时长时起止保持原样，只应用倍数和焦点
    if (hi - lo >= MIN_ZOOM_SECONDS - 1e-9) {
      let start = patch.start ?? z.start
      let end = patch.end ?? z.end
      start = clamp(start, lo, hi - MIN_ZOOM_SECONDS)
      end = clamp(end, lo + MIN_ZOOM_SECONDS, hi)
      if (end - start < MIN_ZOOM_SECONDS) {
        // 只动了一边：另一边让出最短时长
        if (patch.start !== undefined && patch.end === undefined) start = end - MIN_ZOOM_SECONDS
        else end = start + MIN_ZOOM_SECONDS
      }
      z.start = start
      z.end = end
    }
    if (patch.scale !== undefined) {
      z.scale = round1(clamp(patch.scale, ZOOM_SCALE_RANGE.min, ZOOM_SCALE_RANGE.max))
    }
    if (patch.focus !== undefined) z.focus = patch.focus
    z.origin = 'manual'
    touch()
  }

  /**
   * 时间轴拖动 / 键盘微调用：设置片段起止，额外限制在裁剪范围内（片段已经伸出裁剪的部分保留）。
   * 其余约束（相邻片段、最短时长）和 origin 改 manual 由 updateZoom 负责。
   */
  function setZoomRange(id: string, start: number, end: number): void {
    const p = project.value
    const z = p?.zooms.find((x) => x.id === id)
    if (!p || !z) return
    const lo = Math.min(p.trim.start, z.start)
    const hi = Math.max(p.trim.end, z.end)
    updateZoom(id, { start: clamp(start, lo, hi), end: clamp(end, lo, hi) })
  }

  /** 只改倍数（参数面板的滑块用） */
  function setZoomScale(id: string, scale: number): void {
    updateZoom(id, { scale })
  }

  function deleteZoom(id: string): void {
    const p = project.value
    if (!p) return
    const i = p.zooms.findIndex((z) => z.id === id)
    if (i < 0) return
    p.zooms.splice(i, 1)
    if (selectedZoomId.value === id) selectedZoomId.value = null
    touch()
  }

  /** 在当前时间附近添加一个手动缩放片段并选中；放不下（没有 ≥1s 的空隙）返回 null。 */
  function addZoom(): ZoomRegion | null {
    const p = project.value
    if (!p) return null
    const slot = findFreeZoomSlot(
      p.zooms,
      clamp(currentTime.value, p.trim.start, p.trim.end),
      p.trim.start,
      p.trim.end
    )
    if (!slot) return null
    const zoom: ZoomRegion = {
      id: nextManualId(p.zooms),
      start: slot.start,
      end: slot.end,
      scale: ZOOM_SCALE_RANGE.default,
      focus: 'follow',
      origin: 'manual'
    }
    p.zooms.push(zoom)
    p.zooms.sort((a, b) => a.start - b.start)
    selectedZoomId.value = zoom.id
    touch()
    return zoom
  }

  function setBackground(bg: BackgroundSettings): void {
    const p = project.value
    if (!p) return
    p.background = { type: bg.type, value: bg.value }
    wallpaperNeeded()
    touch()
  }

  function setFrame(patch: Partial<FrameSettings>): void {
    const p = project.value
    if (!p) return
    const next = { ...p.frame, ...patch }
    p.frame = {
      padding: clamp(next.padding, 0, 0.2),
      radius: clamp(next.radius, 0, 24),
      shadow: clamp(next.shadow, 0, 1)
    }
    touch()
  }

  function setCursor(patch: Partial<CursorSettings>): void {
    const p = project.value
    if (!p) return
    const next = { ...p.cursor, ...patch }
    p.cursor = {
      size: clamp(next.size, 1.0, 2.5),
      smoothing: clamp(next.smoothing, 0, 1),
      click: next.click,
      hideWhenIdle: next.hideWhenIdle
    }
    touch()
  }

  /** 裁剪范围（T6b 的时间轴用）：夹在 [0, 录制时长]、不短于 MIN_TRIM_SECONDS。 */
  function setTrim(start: number, end: number): void {
    const p = project.value
    if (!p) return
    const s = clamp(start, 0, Math.max(0, duration.value - MIN_TRIM_SECONDS))
    const e = clamp(end, s + MIN_TRIM_SECONDS, duration.value)
    p.trim = { start: s, end: e }
    touch()
  }

  /** 保存时用的纯 JSON 副本（响应式代理不能直接过 IPC） */
  function snapshot(): Project | null {
    return project.value ? (JSON.parse(JSON.stringify(project.value)) as Project) : null
  }

  let saveChain: Promise<void> = Promise.resolve()
  /** 写 project.json（排队，不并发）；成功后清除未保存标记，失败抛错并保持 dirty */
  function save(): Promise<void> {
    const run = async (): Promise<void> => {
      const snap = snapshot()
      if (!snap) throw new Error(t('工程尚未加载'))
      const rev = revision.value
      await window.api.project.save(dir.value, snap)
      savedRevision.value = rev
      persisted.value = true
    }
    const p = saveChain.then(run, run)
    saveChain = p.catch(() => undefined)
    return p
  }

  function markExported(): void {
    persisted.value = true
  }

  return {
    dir,
    meta,
    telemetry,
    cursorText,
    project,
    currentTime,
    playing,
    selectedZoomId,
    loading,
    error,
    previewReady,
    revision,
    savedRevision,
    dirty,
    persisted,
    frameW,
    frameH,
    duration,
    trim,
    trimDuration,
    relativeTime,
    cursorTrack,
    cameraTrack,
    selectedZoom,
    compositorStyle,
    open,
    fail,
    attachPlayback,
    setTime,
    setPlaying,
    play,
    pause,
    toggle,
    seek,
    playbackStats,
    selectZoom,
    updateZoom,
    setZoomRange,
    setZoomScale,
    deleteZoom,
    addZoom,
    setBackground,
    setFrame,
    setCursor,
    setTrim,
    snapshot,
    save,
    markExported
  }
})
