<script setup lang="ts">
// 预览舞台：隐藏的 <video> 提供源画面，合成器把「背景 + 画框 + 镜头 + 光标」画到 canvas 上。
// 取值用的是与导出完全相同的函数（sampleCamera / sampleCursor / activeRipples）和参数。
// 画布尺寸 = 舞台可用区域按源宽高比取最大（宽 ≤ 780，紧凑布局 ≤ 590）× devicePixelRatio。
import { t } from '../../i18n'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { activeRipples, sampleCamera, sampleCursor } from '@core/index'
import { createCompositor, type Compositor } from '../../compositor'
import { mediaUrl } from '../../export/exporter'
import { createPlayback, type Playback } from '../../editor/playback'
import { useEditorStore } from '../../stores/editor'
import UiIcon from '../ui/UiIcon.vue'

const props = defineProps<{ compact: boolean }>()
const store = useEditorStore()

const stageEl = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const videoEl = ref<HTMLVideoElement | null>(null)
/** 画布的 CSS 尺寸 */
const size = ref({ w: 0, h: 0 })
const ready = ref(false)

let compositor: Compositor | null = null
let playback: Playback | null = null
let observer: ResizeObserver | undefined
let disposed = false

const aspect = computed(() => (store.frameH > 0 ? store.frameW / store.frameH : 16 / 10))
const maxWidth = computed(() => (props.compact ? 590 : 780))

const videoUrl = computed(() => {
  const p = store.project
  if (!p) return ''
  return mediaUrl(`${store.dir.replace(/\/+$/, '')}/${p.source.video}`)
})

function fitSize(availW: number, availH: number): { w: number; h: number } {
  const w = Math.max(0, Math.floor(Math.min(maxWidth.value, availW, availH * aspect.value)))
  return { w, h: Math.round(w / aspect.value) }
}

function pixelSize(): { w: number; h: number } {
  const dpr = window.devicePixelRatio || 1
  return { w: Math.max(2, Math.round(size.value.w * dpr)), h: Math.max(2, Math.round(size.value.h * dpr)) }
}

function measure(): void {
  const el = stageEl.value
  if (!el) return
  const cs = getComputedStyle(el)
  const availW = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight)
  const availH = el.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom)
  const next = fitSize(availW, availH)
  if (next.w !== size.value.w || next.h !== size.value.h) size.value = next
}

/** 时刻 t 的一帧：镜头 / 光标 / 涟漪的取值与 exporter.ts 一致 */
function renderAt(t: number): void {
  const video = videoEl.value
  const cam = store.cameraTrack
  const cur = store.cursorTrack
  const tele = store.telemetry
  if (!compositor || !video || !cam || !cur || !tele) return
  compositor.render({
    source: video,
    camera: sampleCamera(cam, t),
    cursor: tele.samples.length > 0 ? sampleCursor(cur, t) : null,
    ripples: activeRipples(tele.clicks, t)
  })
}

function whenVideoReady(video: HTMLVideoElement): Promise<void> {
  return new Promise((resolve, reject) => {
    if (video.readyState >= 2) return resolve()
    const ok = (): void => {
      cleanup()
      resolve()
    }
    const bad = (): void => {
      cleanup()
      reject(new Error(t('视频文件无法播放')))
    }
    const cleanup = (): void => {
      video.removeEventListener('loadeddata', ok)
      video.removeEventListener('error', bad)
    }
    video.addEventListener('loadeddata', ok)
    video.addEventListener('error', bad)
  })
}

async function init(): Promise<void> {
  const video = videoEl.value
  const canvas = canvasEl.value
  const style = store.compositorStyle
  const meta = store.meta
  if (!video || !canvas || !style || !meta) return
  try {
    const px = pixelSize()
    compositor = await createCompositor({
      canvas,
      outW: px.w,
      outH: px.h,
      frameW: store.frameW,
      frameH: store.frameH,
      pixelScale: meta.scale,
      cursorImages: store.telemetry?.cursorImages
    })
    if (disposed) {
      compositor.destroy()
      compositor = null
      return
    }
    compositor.setStyle(style)
    // 创建合成器期间舞台尺寸可能已变
    const px2 = pixelSize()
    if (px2.w !== px.w || px2.h !== px.h) compositor.resize(px2.w, px2.h)

    // media:// 与页面不同源：不加 crossOrigin，WebGL 会因「跨源视频数据」拒绝上传纹理
    video.crossOrigin = 'anonymous'
    video.src = videoUrl.value
    await whenVideoReady(video)
    if (disposed) return

    playback = createPlayback({
      video,
      getTrim: () => store.trim,
      render: renderAt,
      onTime: (t) => store.setTime(t),
      onPlaying: (p) => store.setPlaying(p)
    })
    store.attachPlayback(playback)
    await playback.seek(store.currentTime)
    ready.value = true
    store.previewReady = true
  } catch (err) {
    store.fail(err instanceof Error ? err.message : String(err))
  }
}

onMounted(() => {
  measure()
  observer = new ResizeObserver(measure)
  if (stageEl.value) observer.observe(stageEl.value)
  void init()
})

onBeforeUnmount(() => {
  disposed = true
  observer?.disconnect()
  store.attachPlayback(null)
  store.previewReady = false
  playback?.dispose()
  compositor?.destroy()
  compositor = null
})

// 容器尺寸 / 布局变化 → 重设输出尺寸（合成器会自己重画当前帧）
watch([size, maxWidth], () => {
  measure()
  if (compositor && size.value.w > 0) {
    const px = pixelSize()
    compositor.resize(px.w, px.h)
  }
})
watch(
  () => store.compositorStyle,
  (style) => {
    if (compositor && style) compositor.setStyle(style)
  }
)
// 缩放片段 / 光标平滑变了：暂停时按当前时间重画（播放时每帧都在重画）
watch([() => store.cameraTrack, () => store.cursorTrack], () => playback?.refresh())
</script>

<template>
  <div ref="stageEl" class="stage">
    <video ref="videoEl" class="source-video" preload="auto" playsinline />
    <div class="canvas-box" :style="{ width: `${size.w}px`, height: `${size.h}px` }">
      <canvas
        v-show="ready"
        ref="canvasEl"
        id="preview-canvas"
        class="canvas"
        :style="{ width: `${size.w}px`, height: `${size.h}px` }"
      />
      <div v-if="!ready" class="skeleton" role="status">
        <div class="ring"><UiIcon name="loader-circle" :size="20" spin class="spinner" /></div>
        <div class="head">{{ t('正在加载录制') }}</div>
        <div class="sub">{{ t('正在读取视频帧与生成自动缩放') }}</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.stage {
  flex: 1;
  min-height: 0;
  width: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
}
.source-video {
  position: absolute;
  width: 2px;
  height: 2px;
  opacity: 0;
  pointer-events: none;
}
.canvas-box {
  position: relative;
  border-radius: var(--radius-lg);
  overflow: hidden;
  flex-shrink: 0;
}
.canvas {
  display: block;
}
.skeleton {
  position: absolute;
  inset: 0;
  background: var(--bg-muted);
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.ring {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--accent-icon);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06);
}
.head {
  font-size: 13px;
  font-weight: 600;
}
.sub {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
