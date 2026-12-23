// 导出主流程：录制文件夹 + 工程设置 → 成片 MP4。
// 与预览共用 src/core（镜头 / 光标 / 涟漪）和 compositor，不另写一套画法。
// 取帧按时间戳：输出时刻 t 取「时间戳 ≤ t 的最后一帧」，源是可变帧率。
import { t } from '../i18n'
import {
  ALL_FORMATS,
  AudioSampleSource,
  CanvasSource,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  UrlSource,
  VideoSampleSink,
  canEncodeAudio,
  canEncodeVideo,
  type VideoSample
} from 'mediabunny'
import {
  activeRipples,
  buildCameraTrack,
  buildCursorTrack,
  cursorTrackOptions,
  parseCursorJsonl,
  recordingDuration,
  sampleCamera,
  sampleCursor
} from '@core/index'
import type { Project, RecordingMeta } from '@core/types'
import { createCompositor } from '../compositor'
import { mixAudio } from './audio'
import { AUDIO_BITRATE, AUDIO_SAMPLE_RATE, EXPORT_FPS, outputSize, videoBitrate, type ExportPreset } from './presets'

export interface ExportOptions {
  recordingDir: string
  project: Project
  meta: RecordingMeta
  cursorText: string
  outputPath: string
  preset: ExportPreset
  fps?: number
  onProgress?: (p: { frame: number; total: number; elapsedMs: number }) => void
  signal?: AbortSignal
}

export interface ExportResult {
  outputPath: string
  frames: number
  durationSec: number
  elapsedMs: number
}

/** media:// 地址：media://local/<encodeURIComponent(绝对路径)> */
export function mediaUrl(absPath: string): string {
  return `media://local/${encodeURIComponent(absPath)}`
}

function abortError(): DOMException {
  return new DOMException(t('导出已取消'), 'AbortError')
}

/** 渲染进程里的 path.join（只用于「录制目录 + 文件名」）。 */
function joinPath(dir: string, file: string): string {
  return dir.replace(/\/+$/, '') + '/' + file
}

export async function exportVideo(opts: ExportOptions): Promise<ExportResult> {
  const { project, meta, signal } = opts
  const fps = opts.fps ?? EXPORT_FPS
  const startedAt = performance.now()
  signal?.throwIfAborted()

  const telemetry = parseCursorJsonl(opts.cursorText)
  const duration = recordingDuration(meta, telemetry)
  const trim = project.trim
  const frameW = meta.sizePixels.w
  const frameH = meta.sizePixels.h
  const out = outputSize(opts.preset, frameW, frameH)
  const total = Math.max(1, Math.ceil((trim.end - trim.start) * fps - 1e-9))

  // 时间线只构建一次，之后按时刻取样（纯函数，与预览一致）
  const cursorTrack = buildCursorTrack(telemetry.samples, cursorTrackOptions(telemetry, project.cursor, meta))
  const cameraTrack = buildCameraTrack({
    zooms: project.zooms,
    cursor: cursorTrack,
    keys: telemetry.keys,
    frameW,
    frameH,
    duration,
    trim
  })

  const input = new Input({
    formats: ALL_FORMATS,
    source: new UrlSource(mediaUrl(joinPath(opts.recordingDir, project.source.video)))
  })
  const canvas = document.createElement('canvas')
  canvas.width = out.w
  canvas.height = out.h
  let compositor: Awaited<ReturnType<typeof createCompositor>> | null = null
  let output: Output | null = null
  let outputId: number | null = null

  const cleanup = async (failed: boolean): Promise<void> => {
    compositor?.destroy()
    compositor = null
    if (output && output.state !== 'finalized' && output.state !== 'canceled') {
      await output.cancel().catch(() => undefined)
    }
    input.dispose()
    if (failed && outputId !== null) {
      const id = outputId
      outputId = null
      await window.api.export.abort(id).catch(() => undefined)
    }
  }

  try {
    const videoTrack = await input.getPrimaryVideoTrack()
    if (!videoTrack) throw new Error(t('录制文件里没有视频轨'))
    // 编解码器不可用时必须明确失败，不能让编码器/解码器卡住导致界面一直停在「导出中」
    if (!(await videoTrack.canDecode())) throw new Error(t('此电脑无法解码录制文件的视频（缺少 H.264 解码器）'))
    const audioTracks = (await input.getAudioTracks()).slice(0, 2)
    const sink = new VideoSampleSink(videoTrack)

    compositor = await createCompositor({
      canvas,
      outW: out.w,
      outH: out.h,
      frameW,
      frameH,
      pixelScale: meta.scale,
      cursorImages: telemetry.cursorImages
    })
    compositor.setStyle({ background: project.background, frame: project.frame, cursor: project.cursor })

    // 输出：按位置写文件（MP4 封装结束时会回头改写文件头）
    const id = await window.api.export.open(opts.outputPath)
    outputId = id
    const writable = new WritableStream<{ type: 'write'; data: Uint8Array; position: number }>({
      write: (chunk) => window.api.export.write(id, chunk.position, chunk.data)
    })
    output = new Output({
      format: new Mp4OutputFormat({ fastStart: false }),
      target: new StreamTarget(writable as WritableStream<never>, { chunked: true, chunkSize: 4 * 1024 * 1024 })
    })

    const bitrate = videoBitrate(out.w, out.h)
    const hw = (await canEncodeVideo('avc', { width: out.w, height: out.h, bitrate, hardwareAcceleration: 'prefer-hardware' }))
      ? 'prefer-hardware'
      : 'no-preference'
    if (hw === 'no-preference' && !(await canEncodeVideo('avc', { width: out.w, height: out.h, bitrate }))) {
      throw new Error(t('此电脑不支持 H.264 视频编码（没有可用的硬件或软件编码器），无法导出'))
    }
    const videoSource = new CanvasSource(canvas, {
      codec: 'avc',
      bitrate,
      hardwareAcceleration: hw,
      keyFrameInterval: 2
    })
    output.addVideoTrack(videoSource, { frameRate: fps })

    let audioSource: AudioSampleSource | null = null
    if (audioTracks.length > 0) {
      if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: AUDIO_SAMPLE_RATE, bitrate: AUDIO_BITRATE }))) {
        throw new Error(t('此环境不支持 AAC 编码'))
      }
      audioSource = new AudioSampleSource({ codec: 'aac', bitrate: AUDIO_BITRATE })
      output.addAudioTrack(audioSource)
    }
    await output.start()

    const audioPump = async (): Promise<void> => {
      if (!audioSource) return
      for await (const s of mixAudio(audioTracks, trim, signal)) {
        try {
          await audioSource.add(s)
        } finally {
          s.close()
        }
      }
      audioSource.close()
    }

    const timestamps = function* (): Generator<number> {
      for (let i = 0; i < total; i++) yield trim.start + i / fps
    }

    const videoPump = async (): Promise<void> => {
      let i = 0
      for await (const sample of sink.samplesAtTimestamps(timestamps())) {
        signal?.throwIfAborted()
        let s: VideoSample | null = sample
        if (!s) {
          // t 早于首帧：用首帧顶上
          for await (const first of sink.samples(0)) {
            s = first
            break
          }
        }
        if (!s) throw new Error(t('取不到源画面'))
        const time = trim.start + i / fps
        const frame = s.toVideoFrame()
        try {
          const cam = sampleCamera(cameraTrack, time)
          const cur = sampleCursor(cursorTrack, time)
          compositor!.render({
            source: frame,
            camera: cam,
            cursor: telemetry.samples.length > 0 ? cur : null,
            ripples: activeRipples(telemetry.clicks, time)
          })
        } finally {
          frame.close()
          s.close()
        }
        await videoSource.add(i / fps, 1 / fps)
        i++
        opts.onProgress?.({ frame: i, total, elapsedMs: performance.now() - startedAt })
      }
      videoSource.close()
    }

    await Promise.all([videoPump(), audioPump()])
    signal?.throwIfAborted()
    await output.finalize()
    const finishedId = outputId
    outputId = null
    await window.api.export.close(finishedId)
    await cleanup(false)
    return {
      outputPath: opts.outputPath,
      frames: total,
      durationSec: total / fps,
      elapsedMs: performance.now() - startedAt
    }
  } catch (err) {
    await cleanup(true)
    if (signal?.aborted) throw abortError()
    throw err
  }
}
