// 导出预设：输出尺寸与码率。M1 不改宽高比。

export type ExportPreset = '1080p' | 'source'

/** 导出帧率 */
export const EXPORT_FPS = 60
/** 1920×1080 输出的目标码率（bit/s）；其他尺寸按像素数等比 */
export const BITRATE_1080P = 12_000_000
export const BITRATE_REF_PIXELS = 1920 * 1080
/** 音频 */
export const AUDIO_BITRATE = 192_000
export const AUDIO_SAMPLE_RATE = 48_000

const even = (n: number): number => Math.max(2, Math.round(n / 2) * 2)

/** 保持源宽高比；source = 源像素；1080p = 高 1080、宽按比例取偶数。 */
export function outputSize(preset: ExportPreset, srcW: number, srcH: number): { w: number; h: number } {
  if (preset === 'source') return { w: even(srcW), h: even(srcH) }
  return { w: even((srcW * 1080) / srcH), h: 1080 }
}

export function videoBitrate(w: number, h: number): number {
  return Math.round((BITRATE_1080P * (w * h)) / BITRATE_REF_PIXELS)
}
