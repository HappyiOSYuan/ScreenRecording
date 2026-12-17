import arrowUrl from './assets/cursor-arrow.svg?url'

/** 箭头 SVG 里的热点（箭头尖）位置，单位是 24×24 视口 */
export const CURSOR_TIP = { x: 3, y: 2 }
/** 光标基准高度（点，pt） */
export const CURSOR_BASE_SIZE = 24
/** 涟漪颜色 */
export const RIPPLE_COLOR = 0x2f7bff
const RIPPLE_MAX_RADIUS_PT = 28
const RIPPLE_WIDTH_PT = 2.5
const RIPPLE_ALPHA = 0.7
const RASTER = 192

/** 把箭头 SVG 栅格化成高分辨率画布，缩小使用时保持清晰。 */
export async function rasterizeCursor(): Promise<HTMLCanvasElement> {
  const img = new Image()
  img.src = arrowUrl
  await img.decode()
  const c = document.createElement('canvas')
  c.width = RASTER
  c.height = RASTER
  const ctx = c.getContext('2d')!
  ctx.drawImage(img, 0, 0, RASTER, RASTER)
  return c
}

/** 光标边长（输出像素）：24pt × pixelScale × cursor.size × 内容缩放 × 镜头缩放。 */
export function cursorPixelSize(
  size: number,
  contentW: number,
  frameW: number,
  cameraScale: number,
  pixelScale: number
): number {
  return CURSOR_BASE_SIZE * pixelScale * size * (contentW / frameW) * cameraScale
}

/** 涟漪：半径 0→28pt、线宽 2.5pt（同样换算），半径 ease-out（三次），透明度按 progress 线性 0.7→0。 */
export function rippleParams(
  progress: number,
  contentW: number,
  frameW: number,
  cameraScale: number,
  pixelScale: number,
  cursorSize: number
) {
  const p = Math.min(1, Math.max(0, progress))
  const eased = 1 - (1 - p) * (1 - p) * (1 - p)
  const k = pixelScale * cursorSize * (contentW / frameW) * cameraScale
  return {
    radius: RIPPLE_MAX_RADIUS_PT * k * eased,
    alpha: RIPPLE_ALPHA * (1 - p),
    width: RIPPLE_WIDTH_PT * k
  }
}
