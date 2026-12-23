import type { CursorImage, CursorKind } from '@core/types'
import arrowUrl from './assets/cursor-arrow.svg?url'
import closedHandUrl from './assets/cursor-closedHand.svg?url'
import crosshairUrl from './assets/cursor-crosshair.svg?url'
import ibeamUrl from './assets/cursor-ibeam.svg?url'
import notAllowedUrl from './assets/cursor-notAllowed.svg?url'
import openHandUrl from './assets/cursor-openHand.svg?url'
import pointerUrl from './assets/cursor-pointer.svg?url'
import resizeEWUrl from './assets/cursor-resizeEW.svg?url'
import resizeNESWUrl from './assets/cursor-resizeNESW.svg?url'
import resizeNSUrl from './assets/cursor-resizeNS.svg?url'
import resizeNWSEUrl from './assets/cursor-resizeNWSE.svg?url'

type VectorKind = Exclude<CursorKind, 'custom'>

/** 矢量光标：SVG 和热点（24×24 视口）。除箭头外热点见设计交付说明。 */
const VECTOR: Record<VectorKind, { url: string; x: number; y: number }> = {
  arrow: { url: arrowUrl, x: 3, y: 2 },
  ibeam: { url: ibeamUrl, x: 12, y: 12 },
  pointer: { url: pointerUrl, x: 9, y: 2 },
  openHand: { url: openHandUrl, x: 12, y: 12 },
  closedHand: { url: closedHandUrl, x: 12, y: 12 },
  crosshair: { url: crosshairUrl, x: 12, y: 12 },
  notAllowed: { url: notAllowedUrl, x: 12, y: 12 },
  resizeEW: { url: resizeEWUrl, x: 12, y: 12 },
  resizeNS: { url: resizeNSUrl, x: 12, y: 12 },
  resizeNWSE: { url: resizeNWSEUrl, x: 12, y: 12 },
  resizeNESW: { url: resizeNESWUrl, x: 12, y: 12 }
}
/** 光标基准高度（点，pt） */
export const CURSOR_BASE_SIZE = 24
/** 涟漪颜色 */
export const RIPPLE_COLOR = 0x2f7bff
const RIPPLE_MAX_RADIUS_PT = 28
const RIPPLE_WIDTH_PT = 2.5
const RIPPLE_ALPHA = 0.7
const RASTER = 192

/** 一种光标的画法：画布、尺寸（点）、热点（占宽高的比例） */
export interface CursorGraphic {
  canvas: HTMLCanvasElement
  w: number
  h: number
  anchorX: number
  anchorY: number
}

export interface CursorGraphics {
  arrow: CursorGraphic
  /** 图像 id → 画法；查不到的 id 画箭头 */
  byId: Map<number, CursorGraphic>
  /** 解码失败的自定义图像 id */
  failed: number[]
}

function toCanvas(source: CanvasImageSource, w: number, h: number): HTMLCanvasElement {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  c.getContext('2d')!.drawImage(source, 0, 0, w, h)
  return c
}

/** 把矢量 SVG 栅格化成高分辨率画布，缩小使用时保持清晰。 */
async function rasterizeVector(kind: VectorKind): Promise<CursorGraphic> {
  const { url, x, y } = VECTOR[kind]
  const img = new Image()
  img.src = url
  await img.decode()
  return { canvas: toCanvas(img, RASTER, RASTER), w: CURSOR_BASE_SIZE, h: CURSOR_BASE_SIZE, anchorX: x / 24, anchorY: y / 24 }
}

/** 录到的 PNG 来自录制文件，不可信：只当图片解码，不经过 DOM。 */
async function decodeCustom(image: CursorImage): Promise<CursorGraphic> {
  const bytes = Uint8Array.from(atob(image.png ?? ''), (c) => c.charCodeAt(0))
  const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
  try {
    return {
      canvas: toCanvas(bitmap, bitmap.width, bitmap.height),
      w: image.w,
      h: image.h,
      anchorX: image.hx / image.w,
      anchorY: image.hy / image.h
    }
  } finally {
    bitmap.close()
  }
}

/** 一次把本次录制要用的光标图像全部准备好，渲染时不再等待。 */
export async function loadCursorGraphics(images: CursorImage[]): Promise<CursorGraphics> {
  const kinds = Object.keys(VECTOR) as VectorKind[]
  const vector = new Map(await Promise.all(kinds.map(async (k) => [k, await rasterizeVector(k)] as const)))
  const byId = new Map<number, CursorGraphic>()
  const failed: number[] = []
  await Promise.all(
    images.map(async (image) => {
      if (image.kind !== 'custom') {
        byId.set(image.id, vector.get(image.kind)!)
        return
      }
      try {
        byId.set(image.id, await decodeCustom(image))
      } catch {
        failed.push(image.id)
      }
    })
  )
  return { arrow: vector.get('arrow')!, byId, failed: failed.sort((a, b) => a - b) }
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
