/** 合成器用的纯几何：内容区、镜头视口、源坐标与输出坐标互转。 */

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export interface Point {
  x: number
  y: number
}

export interface CameraView {
  scale: number
  cx: number
  cy: number
}

export interface LayoutInput {
  outW: number
  outH: number
  frameW: number
  frameH: number
  /** 留白，输出短边的比例（frame.padding） */
  padding: number
}

/** 内容区：源画面按比例放进「输出减去四周留白」的区域并居中。 */
export function computeLayout(input: LayoutInput): { content: Rect } {
  const { outW, outH, frameW, frameH, padding } = input
  const pad = Math.max(0, padding) * Math.min(outW, outH)
  const availW = Math.max(1, outW - pad * 2)
  const availH = Math.max(1, outH - pad * 2)
  const k = Math.min(availW / frameW, availH / frameH)
  const w = frameW * k
  const h = frameH * k
  return { content: { x: (outW - w) / 2, y: (outH - h) / 2, w, h } }
}

/** 源坐标里可见的矩形：宽高 = 源宽高 / scale，以 (cx, cy) 为中心。 */
export function cameraViewport(camera: CameraView, frameW: number, frameH: number): Rect {
  const w = frameW / camera.scale
  const h = frameH / camera.scale
  return { x: camera.cx - w / 2, y: camera.cy - h / 2, w, h }
}

export function sourceToOutput(p: Point, viewport: Rect, content: Rect): Point {
  return {
    x: content.x + ((p.x - viewport.x) / viewport.w) * content.w,
    y: content.y + ((p.y - viewport.y) / viewport.h) * content.h
  }
}

export function outputToSource(p: Point, viewport: Rect, content: Rect): Point {
  return {
    x: viewport.x + ((p.x - content.x) / content.w) * viewport.w,
    y: viewport.y + ((p.y - content.y) / content.h) * viewport.h
  }
}
