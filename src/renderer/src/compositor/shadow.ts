import type { Rect } from '@core/layout'

export interface ShadowBitmap {
  canvas: HTMLCanvasElement
  /** 阴影画布左上角在输出坐标里的位置 */
  x: number
  y: number
}

/**
 * 用 Canvas2D 生成带模糊的圆角矩形阴影纹理（不引入额外依赖）。
 * shadow 0..1 控制透明度和模糊半径；outH 用来按 1080p 基准缩放。
 */
export function buildShadow(content: Rect, radius: number, shadow: number, outH: number): ShadowBitmap | null {
  if (shadow <= 0) return null
  const k = outH / 1080
  const blur = (8 + 40 * shadow) * k
  const offsetY = 12 * shadow * k
  const alpha = 0.55 * shadow
  const margin = Math.ceil(blur * 3)
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(content.w) + margin * 2
  canvas.height = Math.ceil(content.h) + margin * 2
  const ctx = canvas.getContext('2d')!
  ctx.filter = `blur(${blur / 2}px)`
  ctx.fillStyle = `rgba(0,0,0,${alpha})`
  ctx.beginPath()
  ctx.roundRect(margin, margin + offsetY, content.w, content.h, radius)
  ctx.fill()
  return { canvas, x: Math.floor(content.x) - margin, y: Math.floor(content.y) - margin }
}
