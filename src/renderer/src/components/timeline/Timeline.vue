<script setup lang="ts">
// 时间轴（handoff §3.4–3.7、§4）：播放条 + 图例 + 缩放控件、刻度尺、视频裁剪轨、缩放片段轨、播放头、横向滚动条。
// 所有对工程的修改都走 stores/editor 的 action；拖动过程只改本地状态，松手才写入。
import { t } from '../../i18n'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { MIN_ZOOM_SECONDS, useEditorStore } from '../../stores/editor'
import PlaybackBar from '../editor/PlaybackBar.vue'
import UiIcon from '../ui/UiIcon.vue'
import Playhead from './Playhead.vue'
import TimeRuler from './TimeRuler.vue'
import VideoTrack from './VideoTrack.vue'
import ZoomTrack from './ZoomTrack.vue'
import { isCommandOnly } from '../../platform'
import {
  anchoredViewStart,
  clamp,
  clampMove,
  clampResizeEnd,
  clampViewStart,
  pxPerSecond,
  scrollThumb,
  stepLevel,
  timeToX,
  visibleDuration,
  xToTime,
  zoomBounds,
  type Viewport
} from './timelineMath'

defineProps<{ compact: boolean }>()
const store = useEditorStore()

/** 轨道左侧：标签 54px + 间距 8px + 轨道 1px 边框 */
const LANE_OFFSET = 63
const LANE_CHROME = 64

const grid = ref<HTMLElement | null>(null)
const gridW = ref(0)
const level = ref(1)
const viewStart = ref(0)
const scrubbing = ref(false)
const scrubTime = ref(0)

const vp = computed<Viewport>(() => ({
  duration: store.duration,
  level: level.value,
  viewStart: viewStart.value,
  width: Math.max(0, gridW.value - LANE_CHROME)
}))
const zoomsSorted = computed(() => [...(store.project?.zooms ?? [])].sort((a, b) => a.start - b.start))
const thumb = computed(() => scrollThumb(store.duration, level.value, viewStart.value))

const displayTime = computed(() => (scrubbing.value ? scrubTime.value : store.currentTime))
const playheadX = computed(() => timeToX(displayTime.value, vp.value))
const playheadVisible = computed(() => vp.value.width > 0 && playheadX.value >= -1 && playheadX.value <= vp.value.width + 1)

let ro: ResizeObserver | null = null
onMounted(() => {
  if (grid.value) {
    gridW.value = grid.value.clientWidth
    ro = new ResizeObserver(() => {
      gridW.value = grid.value?.clientWidth ?? 0
    })
    ro.observe(grid.value)
  }
  window.addEventListener('keydown', onKeydown)
})
onBeforeUnmount(() => {
  ro?.disconnect()
  window.removeEventListener('keydown', onKeydown)
  stopScrub?.()
})

// ---- 缩放 / 滚动 ----

function setLevel(next: number, anchor: number): void {
  if (next === level.value) return
  viewStart.value = anchoredViewStart(anchor, { duration: store.duration, level: level.value, viewStart: viewStart.value }, next)
  level.value = next
}
function zoomBy(dir: 1 | -1): void {
  setLevel(stepLevel(level.value, dir), displayTime.value)
}
function resetZoom(): void {
  setLevel(1, displayTime.value)
}
const levelText = computed(() => `${level.value * 100}%`)

function scrollBySeconds(dt: number): void {
  viewStart.value = clampViewStart(viewStart.value + dt, store.duration, level.value)
}

let lastWheelZoom = 0
function onWheel(e: WheelEvent): void {
  if (e.ctrlKey || e.metaKey) {
    e.preventDefault()
    const now = performance.now()
    if (now - lastWheelZoom < 140) return
    lastWheelZoom = now
    zoomBy(e.deltaY < 0 ? 1 : -1)
    return
  }
  if (level.value <= 1) return
  const d = e.shiftKey ? e.deltaY || e.deltaX : e.deltaX
  if (!d) return
  e.preventDefault()
  const pps = pxPerSecond(vp.value)
  if (pps > 0) scrollBySeconds(d / pps)
}

/** 播放中播放头跑出可视区域：翻到它所在的那一页 */
watch(
  () => store.currentTime,
  (t) => {
    if (!store.playing || scrubbing.value || level.value <= 1) return
    const vis = visibleDuration(store.duration, level.value)
    if (t < viewStart.value || t > viewStart.value + vis) {
      viewStart.value = clampViewStart(t - vis * 0.1, store.duration, level.value)
    }
  }
)
watch(
  () => store.duration,
  () => {
    level.value = 1
    viewStart.value = 0
  }
)

// 横向滚动条
const scrollTrack = ref<HTMLElement | null>(null)
function onScrollDown(e: PointerEvent): void {
  if (e.button !== 0 || level.value <= 1) return
  const el = scrollTrack.value
  if (!el) return
  const rect = el.getBoundingClientRect()
  const perPx = store.duration / rect.width
  const onThumb = (e.target as HTMLElement).dataset['thumb'] === '1'
  if (!onThumb) {
    // 点在轨道上：把滑块中心移到点击处
    const vis = visibleDuration(store.duration, level.value)
    viewStart.value = clampViewStart((e.clientX - rect.left) * perPx - vis / 2, store.duration, level.value)
  }
  const startX = e.clientX
  const startView = viewStart.value
  const move = (ev: PointerEvent): void => {
    viewStart.value = clampViewStart(startView + (ev.clientX - startX) * perPx, store.duration, level.value)
  }
  const up = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', up)
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', up)
}

// ---- 播放头定位 / 拖动（节流到每帧一次）----

const nextFrame = (): Promise<void> => new Promise((r) => requestAnimationFrame(() => r()))
let pendingSeek: number | null = null
let seeking = false
async function runSeeks(): Promise<void> {
  seeking = true
  try {
    while (pendingSeek !== null) {
      await nextFrame()
      const t = pendingSeek
      pendingSeek = null
      if (t !== null) await store.seek(t)
    }
  } finally {
    seeking = false
  }
}
function requestSeek(t: number): void {
  pendingSeek = t
  if (!seeking) void runSeeks()
}

function timeAtClientX(clientX: number): number {
  const rect = grid.value?.getBoundingClientRect()
  if (!rect) return 0
  return xToTime(clientX - rect.left - LANE_OFFSET, vp.value)
}
/** 播放头只能在裁剪范围内 */
const clampToTrim = (t: number): number => clamp(t, store.trim.start, store.trim.end)

let stopScrub: (() => void) | null = null
function beginScrub(e: PointerEvent): void {
  if (e.button !== 0 || store.duration <= 0) return
  e.preventDefault()
  stopScrub?.()
  const startX = e.clientX
  let dragged = false
  const apply = (clientX: number): void => {
    const t = clampToTrim(timeAtClientX(clientX))
    scrubTime.value = t
    requestSeek(t)
  }
  scrubbing.value = true
  apply(e.clientX)
  const move = (ev: PointerEvent): void => {
    if (!dragged && Math.abs(ev.clientX - startX) >= 3) {
      dragged = true
      store.pause() // 拖动时暂停播放
    }
    apply(ev.clientX)
  }
  const finish = (): void => {
    window.removeEventListener('pointermove', move)
    window.removeEventListener('pointerup', finish)
    window.removeEventListener('pointercancel', finish)
    stopScrub = null
    store.setTime(scrubTime.value)
    scrubbing.value = false
  }
  window.addEventListener('pointermove', move)
  window.addEventListener('pointerup', finish)
  window.addEventListener('pointercancel', finish)
  stopScrub = finish
}

// ---- 裁剪 / 片段 ----

function onTrimPreview(t: number): void {
  requestSeek(t)
}
function onTrimCommit(start: number, end: number): void {
  store.setTrim(start, end)
  // 播放头不能留在裁掉的区域
  const t = clampToTrim(store.currentTime)
  if (Math.abs(t - store.currentTime) > 1e-6) void store.seek(t)
}
function onZoomCommit(id: string, start: number, end: number): void {
  store.setZoomRange(id, start, end)
}

// ---- 键盘 ----

function ownsArrows(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  if (el.isContentEditable) return true
  if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName)) return true
  const role = el.getAttribute('role')
  return role === 'slider' || role === 'switch' || role === 'radio'
}

function onKeydown(e: KeyboardEvent): void {
  if (isCommandOnly(e)) {
    if (e.key === '=' || e.key === '+') {
      e.preventDefault()
      zoomBy(1)
    } else if (e.key === '-') {
      e.preventDefault()
      zoomBy(-1)
    } else if (e.key === '0') {
      e.preventDefault()
      resetZoom()
    }
    return
  }
  if (e.metaKey || e.ctrlKey) return
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  const z = store.selectedZoom
  if (!z || !store.project || ownsArrows(e.target)) return
  e.preventDefault()
  const d = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1)
  const bounds = zoomBounds(store.project.zooms, z.id, store.trim)
  // ← / → 整体平移 0.1s（Shift 1s）；Option + ← / → 只动结束边缘
  const span = e.altKey ? clampResizeEnd(z, z.end + d, bounds, MIN_ZOOM_SECONDS, false) : clampMove(z, d, bounds, false)
  if (Math.abs(span.start - z.start) > 1e-9 || Math.abs(span.end - z.end) > 1e-9) {
    store.setZoomRange(z.id, span.start, span.end)
  }
}
</script>

<template>
  <div :class="['timeline', { compact }]" data-testid="timeline" @wheel="onWheel">
    <div class="tl-topbar">
      <PlaybackBar :compact="compact" />
      <div class="tl-tools-right">
        <div class="tl-legend" aria-hidden="true">
          <span class="tl-legend-item"><span class="legend-chip auto" /><span>{{ compact ? t('自动') : t('自动生成') }}</span></span>
          <span class="tl-legend-item"><span class="legend-chip manual" /><span>{{ compact ? t('手动') : t('手动修改') }}</span></span>
        </div>
        <div class="tl-zoom-ctrl" role="group" :aria-label="t('时间轴缩放')">
          <button
            type="button"
            class="tl-zoom-btn"
            data-testid="tl-zoom-out"
            :aria-label="t('缩小时间轴')"
            :disabled="level <= 1"
            @click="zoomBy(-1)"
          >
            <UiIcon name="minus" :size="12" />
          </button>
          <span class="tl-zoom-val mono" data-testid="tl-zoom-val">{{ levelText }}</span>
          <button
            type="button"
            class="tl-zoom-btn"
            data-testid="tl-zoom-in"
            :aria-label="t('放大时间轴')"
            :disabled="level >= 8"
            @click="zoomBy(1)"
          >
            <UiIcon name="plus" :size="12" />
          </button>
        </div>
      </div>
    </div>

    <div ref="grid" class="tl-grid">
      <div class="tl-rows">
        <TimeRuler :vp="vp" @scrub="beginScrub" />
        <VideoTrack :vp="vp" :trim="store.trim" @preview="onTrimPreview" @commit="onTrimCommit" @scrub="beginScrub" />
        <ZoomTrack
          :vp="vp"
          :zooms="zoomsSorted"
          :selected-id="store.selectedZoomId"
          :trim="store.trim"
          @select="store.selectZoom($event)"
          @commit="onZoomCommit"
          @scrub="beginScrub"
        />
        <div class="tl-scrollbar-row">
          <div ref="scrollTrack" class="tl-scrollbar-track" data-testid="tl-scrollbar" @pointerdown="onScrollDown">
            <div
              :class="['tl-scrollbar-thumb', { idle: level <= 1 }]"
              data-thumb="1"
              :style="{ left: `${thumb.left * 100}%`, width: `${thumb.width * 100}%` }"
            />
          </div>
        </div>
        <div class="ph-layer" :style="{ width: `${vp.width}px` }">
          <Playhead v-if="playheadVisible" :x="playheadX" :dragging="scrubbing" @down="beginScrub" />
        </div>
      </div>
    </div>
  </div>
</template>

<style>
/* 轨道行布局：由 VideoTrack / ZoomTrack 共用（不加 scoped） */
.timeline .tl-track-row {
  display: flex;
  align-items: center;
  gap: 8px;
}
.timeline .tl-track-label {
  width: 54px;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
  flex-shrink: 0;
  display: flex;
  align-items: center;
  gap: 5px;
}
</style>

<style scoped>
.timeline {
  --video-lane-h: 44px;
  --zoom-lane-h: 48px;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.timeline.compact {
  --video-lane-h: 36px;
  --zoom-lane-h: 38px;
  gap: 8px;
}
.tl-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.tl-tools-right {
  display: flex;
  align-items: center;
  gap: 12px;
}
.tl-legend {
  display: flex;
  align-items: center;
  gap: 10px;
}
.tl-legend-item {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-secondary);
}
.legend-chip {
  width: 12px;
  height: 8px;
  border-radius: 2.5px;
}
.legend-chip.auto {
  background: var(--accent-soft);
  border: 1.5px dashed #818cf8;
}
.legend-chip.manual {
  background: var(--accent);
}
.tl-zoom-ctrl {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  background: var(--bg-muted);
  border: 1px solid var(--border-default);
  border-radius: 7px;
  padding: 2px;
}
.tl-zoom-btn {
  width: 22px;
  height: 20px;
  padding: 0;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-primary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: default;
  transition: background-color 150ms ease-out;
}
.tl-zoom-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}
.tl-zoom-btn:disabled {
  color: var(--text-secondary);
  opacity: 0.55;
}
.tl-zoom-val {
  min-width: 36px;
  text-align: center;
  font-size: 11px;
  font-weight: 500;
  color: var(--text-secondary);
}

.tl-grid {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  justify-content: center;
}
.tl-rows {
  position: relative;
  isolation: isolate;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.compact .tl-rows {
  gap: 7px;
}
.tl-scrollbar-row {
  padding-left: 63px;
  display: flex;
  align-items: center;
  height: 8px;
}
.tl-scrollbar-track {
  position: relative;
  width: 100%;
  height: 6px;
  border-radius: var(--radius-pill);
  background: var(--bg-muted);
}
.tl-scrollbar-thumb {
  position: absolute;
  top: 0;
  bottom: 0;
  border-radius: var(--radius-pill);
  background: var(--switch-off);
  transition: opacity 150ms ease-out;
}
.tl-scrollbar-thumb.idle {
  opacity: 0.45;
}
.ph-layer {
  position: absolute;
  left: 63px;
  top: 0;
  bottom: 0;
  pointer-events: none;
}
</style>
