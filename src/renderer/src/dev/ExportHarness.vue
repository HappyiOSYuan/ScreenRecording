<script setup lang="ts">
// 导出测试页：只在 index.html?harness=export&dir=<录制目录> 时渲染，供 e2e 使用。
// 页面把测试用的函数挂在 window.__exportHarness 上，由 tests/e2e/export.spec.ts 调用。
import { onMounted, ref } from 'vue'
import {
  activeRipples,
  buildCameraTrack,
  buildCursorTrack,
  cursorTrackOptions,
  createProject,
  parseCursorJsonl,
  parseProject,
  recordingDuration,
  sampleCamera,
  sampleCursor
} from '@core/index'
import type { Project, RecordingMeta } from '@core/types'
import { createCompositor, type Compositor } from '../compositor'
import { exportVideo, mediaUrl, type ExportResult } from '../export/exporter'
import { EXPORT_FPS, outputSize } from '../export/presets'
import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny'

interface CompareItem {
  t: number
  meanAbsDiff: number
  exportedPng: string
  previewPng: string
}

interface HarnessApi {
  info(): { project: Project; meta: RecordingMeta }
  run(outputPath: string): Promise<ExportResult>
  runAndAbort(outputPath: string): Promise<string>
  probe(outputPath: string): Promise<{ width: number; height: number; durationSec: number; hasAudio: boolean; fps: number; frames: number; maxGapSec: number }>
  compare(outputPath: string, times: number[]): Promise<CompareItem[]>
}

const params = new URLSearchParams(location.search)
const dir = params.get('dir') ?? ''
const status = ref('loading')

let project: Project
let meta: RecordingMeta
let cursorText = ''

async function loadText(name: string): Promise<string> {
  const r = await fetch(mediaUrl(`${dir.replace(/\/+$/, '')}/${name}`))
  if (!r.ok) throw new Error(`读取 ${name} 失败：${r.status}`)
  return r.text()
}

function toPng(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL('image/png')
}

async function openSink(path: string): Promise<{ input: Input; sink: VideoSampleSink }> {
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(mediaUrl(path)) })
  const track = await input.getPrimaryVideoTrack()
  if (!track) throw new Error('没有视频轨')
  return { input, sink: new VideoSampleSink(track) }
}

function readRgb(canvas: HTMLCanvasElement): Uint8ClampedArray {
  return canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height).data
}

const api: HarnessApi = {
  info: () => ({ project, meta }),

  run: (outputPath) =>
    exportVideo({ recordingDir: dir, project, meta, cursorText, outputPath, preset: '1080p' }),

  runAndAbort: async (outputPath) => {
    const ctl = new AbortController()
    try {
      await exportVideo({
        recordingDir: dir,
        project,
        meta,
        cursorText,
        outputPath,
        preset: '1080p',
        signal: ctl.signal,
        onProgress: (p) => {
          if (p.frame >= 20) ctl.abort()
        }
      })
      return 'finished'
    } catch (err) {
      return err instanceof DOMException ? err.name : String(err)
    }
  },

  probe: async (outputPath) => {
    const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(mediaUrl(outputPath)) })
    try {
      const v = await input.getPrimaryVideoTrack()
      if (!v) throw new Error('没有视频轨')
      const audio = await input.getAudioTracks()
      const durationSec = await input.computeDuration()
      const sink = new VideoSampleSink(v)
      let frames = 0
      let prev = -1
      let maxGap = 0
      for await (const s of sink.samples()) {
        if (prev >= 0) maxGap = Math.max(maxGap, s.timestamp - prev)
        prev = s.timestamp
        frames++
        s.close()
      }
      const fps = frames > 1 ? (frames - 1) / prev : 0
      return {
        width: v.displayWidth,
        height: v.displayHeight,
        durationSec,
        hasAudio: audio.length > 0,
        fps,
        frames,
        maxGapSec: maxGap
      }
    } finally {
      input.dispose()
    }
  },

  // 对每个时刻：解码导出文件的对应帧 vs. 同一合成器同一时刻渲染（源帧取 ≤ t 的最后一帧，模拟预览）
  compare: async (outputPath, times) => {
    const telemetry = parseCursorJsonl(cursorText)
    const duration = recordingDuration(meta, telemetry)
    const frameW = meta.sizePixels.w
    const frameH = meta.sizePixels.h
    const out = outputSize('1080p', frameW, frameH)
    const cursorTrack = buildCursorTrack(telemetry.samples, cursorTrackOptions(telemetry, project.cursor, meta))
    const cameraTrack = buildCameraTrack({
      zooms: project.zooms,
      cursor: cursorTrack,
      keys: telemetry.keys,
      frameW,
      frameH,
      duration,
      trim: project.trim
    })
    const previewCanvas = document.createElement('canvas')
    previewCanvas.width = out.w
    previewCanvas.height = out.h
    const comp: Compositor = await createCompositor({
      canvas: previewCanvas,
      outW: out.w,
      outH: out.h,
      frameW,
      frameH,
      pixelScale: meta.scale,
      cursorImages: telemetry.cursorImages
    })
    comp.setStyle({ background: project.background, frame: project.frame, cursor: project.cursor })

    const src = await openSink(`${dir.replace(/\/+$/, '')}/${project.source.video}`)
    const exp = await openSink(outputPath)
    const a = document.createElement('canvas')
    const b = document.createElement('canvas')
    a.width = b.width = out.w
    a.height = b.height = out.h
    const results: CompareItem[] = []
    try {
      for (const tReq of times) {
        const i = Math.round(tReq * EXPORT_FPS)
        const t = project.trim.start + i / EXPORT_FPS
        // 导出文件的帧（时间戳 = i/fps）
        const es = await exp.sink.getSample(i / EXPORT_FPS + 0.0005)
        if (!es) throw new Error(`导出文件里没有 ${t}s 的帧`)
        es.draw(a.getContext('2d')!, 0, 0)
        es.close()
        // 预览：源帧 ≤ t 的最后一帧，同一合成器同一时刻
        const ss = await src.sink.getSample(t)
        if (!ss) throw new Error(`源视频里没有 ${t}s 的帧`)
        const frame = ss.toVideoFrame()
        comp.render({
          source: frame,
          camera: sampleCamera(cameraTrack, t),
          cursor: sampleCursor(cursorTrack, t),
          ripples: activeRipples(telemetry.clicks, t)
        })
        frame.close()
        ss.close()
        b.getContext('2d')!.drawImage(previewCanvas, 0, 0)
        const da = readRgb(a)
        const db = readRgb(b)
        let sum = 0
        let n = 0
        for (let k = 0; k < da.length; k += 4) {
          sum += Math.abs(da[k] - db[k]) + Math.abs(da[k + 1] - db[k + 1]) + Math.abs(da[k + 2] - db[k + 2])
          n += 3
        }
        results.push({ t, meanAbsDiff: sum / n, exportedPng: toPng(a), previewPng: toPng(b) })
      }
    } finally {
      comp.destroy()
      src.input.dispose()
      exp.input.dispose()
    }
    return results
  }
}

onMounted(async () => {
  try {
    meta = JSON.parse(await loadText('meta.json')) as RecordingMeta
    cursorText = await loadText('cursor.jsonl')
    // 录制目录里有保存过的工程就用它（和编辑器一样），否则按新工程
    project = await loadText('project.json').then(
      (text) => parseProject(JSON.parse(text)),
      () => createProject(meta, parseCursorJsonl(cursorText))
    )
    ;(window as unknown as { __exportHarness: HarnessApi }).__exportHarness = api
    status.value = 'ready'
  } catch (err) {
    status.value = `error: ${String(err)}`
  }
})
</script>

<template>
  <div class="export-harness">
    <span id="status">{{ status }}</span>
  </div>
</template>
