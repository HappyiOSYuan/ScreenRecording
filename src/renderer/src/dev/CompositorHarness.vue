<script setup lang="ts">
// 合成器测试页：只在 index.html?harness=compositor 时渲染，供截图测试使用。
import { onMounted, ref } from 'vue'
import { createCompositor, type CompositorStyle, type RenderInput } from '../compositor'
import { activeRipples, buildCursorTrack, cursorTrackOptions, parseCursorJsonl, sampleCursor } from '@core/index'

const SRC_W = 2560
const SRC_H = 1600
const OUT_W = 1920
const OUT_H = 1080

const canvasEl = ref<HTMLCanvasElement | null>(null)
const status = ref('loading')
const result = ref('')

function makeSource(): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = SRC_W
  c.height = SRC_H
  const ctx = c.getContext('2d')!
  ctx.fillStyle = '#f4f4f6'
  ctx.fillRect(0, 0, SRC_W, SRC_H)
  ctx.strokeStyle = '#c4c4cc'
  ctx.lineWidth = 2
  for (let x = 0; x <= SRC_W; x += 160) {
    ctx.beginPath()
    ctx.moveTo(x, 0)
    ctx.lineTo(x, SRC_H)
    ctx.stroke()
  }
  for (let y = 0; y <= SRC_H; y += 160) {
    ctx.beginPath()
    ctx.moveTo(0, y)
    ctx.lineTo(SRC_W, y)
    ctx.stroke()
  }
  const blocks: [number, number, string][] = [
    [0, 0, '#e53935'],
    [SRC_W - 240, 0, '#43a047'],
    [0, SRC_H - 240, '#1e88e5'],
    [SRC_W - 240, SRC_H - 240, '#fdd835']
  ]
  for (const [x, y, col] of blocks) {
    ctx.fillStyle = col
    ctx.fillRect(x, y, 240, 240)
  }
  ctx.strokeStyle = '#111'
  ctx.lineWidth = 6
  ctx.beginPath()
  ctx.moveTo(SRC_W / 2 - 120, SRC_H / 2)
  ctx.lineTo(SRC_W / 2 + 120, SRC_H / 2)
  ctx.moveTo(SRC_W / 2, SRC_H / 2 - 120)
  ctx.lineTo(SRC_W / 2, SRC_H / 2 + 120)
  ctx.stroke()
  ctx.fillStyle = '#111'
  ctx.font = '48px sans-serif'
  const label = (t: string, x: number, y: number): void => {
    ctx.fillText(t, x, y)
  }
  label('0,0', 260, 60)
  label('2560,0', SRC_W - 560, 60)
  label('0,1600', 260, SRC_H - 30)
  label('2560,1600', SRC_W - 620, SRC_H - 30)
  label('1280,800', SRC_W / 2 + 20, SRC_H / 2 - 20)
  return c
}

const DEFAULT: CompositorStyle = {
  background: { type: 'gradient', value: 'preset-3' },
  frame: { padding: 0.08, radius: 12, shadow: 0.5 },
  cursor: { size: 1.5, smoothing: 0.5, click: 'ripple', hideWhenIdle: true }
}

interface Scene {
  style: CompositorStyle
  input: Omit<RenderInput, 'source'>
}

const scenes: Record<string, Scene> = {
  '1': { style: DEFAULT, input: { camera: { scale: 1, cx: 1280, cy: 800 }, cursor: null, ripples: [] } },
  '2': { style: DEFAULT, input: { camera: { scale: 2, cx: 1920, cy: 1200 }, cursor: null, ripples: [] } },
  '3': {
    style: DEFAULT,
    input: {
      camera: { scale: 1, cx: 1280, cy: 800 },
      cursor: { x: 1280, y: 800, pressed: false },
      ripples: [
        { x: 1280, y: 800, progress: 0.35 },
        { x: 1800, y: 1100, progress: 0.7 }
      ]
    }
  },
  '4': {
    style: {
      background: { type: 'color', value: 'solid-3' },
      frame: { padding: 0, radius: 0, shadow: 0 },
      cursor: DEFAULT.cursor
    },
    input: { camera: { scale: 1, cx: 1280, cy: 800 }, cursor: null, ripples: [] }
  }
}

function readPixels(canvas: HTMLCanvasElement): Uint8ClampedArray {
  const c = document.createElement('canvas')
  c.width = canvas.width
  c.height = canvas.height
  const ctx = c.getContext('2d')!
  ctx.drawImage(canvas, 0, 0)
  return ctx.getImageData(0, 0, c.width, c.height).data
}

/**
 * 「只画箭头」的旧数据（只有位置和点击）走完整链路：解析 → 时间线（平滑 0、静止不隐藏）→ 合成。
 * 结果与 1.2 版本画出的基准图逐像素比较（tests/fixtures/legacy-cursor/）。
 */
async function renderLegacy(canvas: HTMLCanvasElement): Promise<string[]> {
  const lines: object[] = []
  for (let i = 0; i <= 240; i++) {
    const t = i / 120
    lines.push({ t, x: 300 + t * 871.3, y: 250 + t * 512.7, buttons: t >= 1 && t <= 1.2 ? 1 : 0 })
  }
  for (const [t, type] of [[1, 'down'], [1.2, 'up']] as const) {
    lines.push({ t, type, button: 'left', x: 300 + t * 871.3, y: 250 + t * 512.7, buttons: type === 'down' ? 1 : 0 })
  }
  const telemetry = parseCursorJsonl(lines.map((l) => JSON.stringify(l)).join('\n'))
  const settings = { size: 1.5, smoothing: 0, click: 'ripple' as const, hideWhenIdle: false }
  const track = buildCursorTrack(telemetry.samples, cursorTrackOptions(telemetry, settings, { scale: 2 }))
  const comp = await createCompositor({ canvas, outW: 960, outH: 600, frameW: SRC_W, frameH: SRC_H, pixelScale: 2 })
  const source = makeSource()
  const cases = [
    { t: 0.0123, size: 1.5, camera: { scale: 1, cx: 1280, cy: 800 } },
    { t: 0.5371, size: 1, camera: { scale: 1, cx: 1280, cy: 800 } },
    { t: 1.0917, size: 1.5, camera: { scale: 2.3, cx: 1350, cy: 850 } },
    { t: 1.4149, size: 2.5, camera: { scale: 3, cx: 1550, cy: 970 } }
  ]
  const shots = cases.map((c) => {
    comp.setStyle({ ...DEFAULT, cursor: { ...settings, size: c.size } })
    comp.render({ source, camera: c.camera, cursor: sampleCursor(track, c.t), ripples: activeRipples(telemetry.clicks, c.t) })
    return canvas.toDataURL('image/png')
  })
  comp.destroy()
  return shots
}

onMounted(async () => {
  const params = new URLSearchParams(location.search)
  const sceneId = params.get('scene') ?? '1'
  const canvas = canvasEl.value!
  if (sceneId === 'legacy') {
    ;(window as unknown as { __legacyShots: string[] }).__legacyShots = await renderLegacy(canvas)
    status.value = 'ready'
    return
  }
  const comp = await createCompositor({
    canvas,
    outW: OUT_W,
    outH: OUT_H,
    frameW: SRC_W,
    frameH: SRC_H,
    pixelScale: 2
  })
  const source = makeSource()
  if (sceneId === 'consistency') {
    const scene = scenes['3']
    comp.setStyle(scene.style)
    comp.render({ ...scene.input, source })
    const a = readPixels(canvas)
    const bmp = await createImageBitmap(source)
    comp.render({ ...scene.input, source: bmp })
    const b = readPixels(canvas)
    comp.render({ ...scene.input, source })
    const c = readPixels(canvas)
    let diffBitmap = 0
    let diffRepeat = 0
    for (let i = 0; i < a.length; i++) {
      if (a[i] !== b[i]) diffBitmap++
      if (a[i] !== c[i]) diffRepeat++
    }
    result.value = JSON.stringify({ diffBitmap, diffRepeat })
  } else {
    const scene = scenes[sceneId] ?? scenes['1']
    comp.setStyle(scene.style)
    comp.render({ ...scene.input, source })
  }
  status.value = 'ready'
})
</script>

<template>
  <div class="harness">
    <canvas id="out" ref="canvasEl" :width="OUT_W" :height="OUT_H"></canvas>
    <span id="status">{{ status }}</span>
    <span id="result">{{ result }}</span>
  </div>
</template>

<style>
.harness {
  background: #333;
  width: 1920px;
  height: 1080px;
  position: relative;
}
.harness canvas {
  display: block;
}
.harness span {
  position: absolute;
  left: 0;
  top: 0;
  font-size: 1px;
  color: transparent;
}
</style>
