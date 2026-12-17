// 控制条（HUD）窗口的摆放：纯函数，不依赖 Electron，便于单测。
//
// 窗口 = 内容 + 阴影留白（HUD_PAD）。窗口始终整个落在显示器的 workArea 内。
// 锚点（HudAnchor）= 用户放下（或默认）的位置：
//   card / error：x = 长条水平中点；recording：x = 长条右边缘（「停止」与「开始录制」同一位置，向左加宽）
//   bottom = 长条底边的屏幕 y（窗口底边 = bottom + HUD_PAD.bottom）
// 窗口面板抽屉、提示向上展开；上方空间不够时整体夹进 workArea（下移），不翻转。
import type { HudMode, HudOrientation } from '@shared/ipc'

export const HUD_PAD = { x: 48, top: 28, bottom: 24 }

export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

export interface Size {
  width: number
  height: number
}

export interface HudAnchor {
  x: number
  bottom: number
  /** 锚点所在的显示器；它被拔掉后回退到默认位置 */
  displayId: number
}

export interface DisplayLite {
  id: number
  workArea: Rect
}

/** 靠近屏幕哪条边（竖排布局用，本轮只给出结果） */
export interface EdgeProximity {
  edge: 'left' | 'right' | 'none'
  /** 长条到该边的距离（edge 为 none 时是到最近一边的距离） */
  distance: number
}

/**
 * 录制前长条（card）要给录制态长条留的左侧空间：录制态向左加宽（计时区），窗口必须仍整个落在 workArea 内，
 * 否则被夹取会把「停止」推离「开始录制」。实测加宽约 98px；取更大的值留余量（计时到 1:02:15 会略宽）。
 */
export const RECORDING_RESERVE = 120

/** card 形态的有效 workArea：左侧让出 reserve（其他形态不让）。 */
export function reservedArea(mode: HudMode, wa: Rect, reserve: number): Rect {
  if (mode !== 'card' || reserve <= 0) return wa
  const r = Math.min(reserve, Math.max(0, wa.width - 1))
  return { ...wa, x: wa.x + r, width: wa.width - r }
}

/** 离屏幕边这么近（长条边缘到 workArea 边缘）算「靠边」 */
export const EDGE_THRESHOLD = 64

export function windowSize(contentWidth: number, contentHeight: number): Size {
  return { width: Math.ceil(contentWidth) + HUD_PAD.x * 2, height: Math.ceil(contentHeight) + HUD_PAD.top + HUD_PAD.bottom }
}

/** 默认锚点：显示器底部居中、长条底边距 workArea 底 24。 */
export function defaultAnchor(mode: HudMode, wa: Rect, displayId: number, mainWidth: number): HudAnchor {
  const center = wa.x + wa.width / 2
  return {
    x: mode === 'recording' ? center + mainWidth / 2 : center,
    bottom: wa.y + wa.height - HUD_PAD.bottom,
    displayId
  }
}

export function clampRect(r: Rect, wa: Rect): Rect {
  const width = Math.min(r.width, wa.width)
  const height = Math.min(r.height, wa.height)
  return {
    width,
    height,
    x: Math.max(wa.x, Math.min(r.x, wa.x + wa.width - width)),
    y: Math.max(wa.y, Math.min(r.y, wa.y + wa.height - height))
  }
}

/** 按锚点算窗口 bounds（anchor 为 null = 默认位置）。 */
export function placeHud(p: {
  mode: HudMode
  anchor: HudAnchor | null
  size: Size
  mainWidth: number
  display: DisplayLite
  /** card 形态左侧给录制态长条预留的宽度（默认 RECORDING_RESERVE） */
  reserveLeft?: number
}): Rect {
  const wa = p.display.workArea
  const anchor = p.anchor ?? defaultAnchor(p.mode, wa, p.display.id, p.mainWidth)
  const x = p.mode === 'recording' ? anchor.x - p.mainWidth / 2 - p.size.width / 2 : anchor.x - p.size.width / 2
  const y = anchor.bottom + HUD_PAD.bottom - p.size.height
  const area = reservedArea(p.mode, wa, p.reserveLeft ?? RECORDING_RESERVE)
  return clampRect({ x: Math.round(x), y: Math.round(y), width: p.size.width, height: p.size.height }, area)
}

/** 由窗口当前 bounds 反推锚点（拖动结束、形态切换时用）。 */
export function anchorFromBounds(mode: HudMode, b: Rect, mainWidth: number, displayId: number): HudAnchor {
  const center = b.x + b.width / 2
  return {
    x: mode === 'recording' ? center + mainWidth / 2 : center,
    bottom: b.y + b.height - HUD_PAD.bottom,
    displayId
  }
}

/** 形态切换时换算锚点的 x：card/error 是长条中点，recording 是长条右边缘。 */
export function convertAnchor(a: HudAnchor, from: HudMode, to: HudMode, fromMain: number): HudAnchor {
  if ((from === 'recording') === (to === 'recording')) return a
  return { ...a, x: to === 'recording' ? a.x + fromMain / 2 : a.x - fromMain / 2 }
}

/** 记住的锚点所在的显示器还在才用，否则回退到默认（null）。 */
export function usableAnchor(anchor: HudAnchor | null, displayIds: readonly number[]): HudAnchor | null {
  return anchor && displayIds.includes(anchor.displayId) ? anchor : null
}

/** 长条（不含阴影留白）靠近屏幕左右哪条边。bar = 长条在屏幕上的矩形。 */
export function edgeProximity(bar: { left: number; right: number }, wa: Rect, threshold = EDGE_THRESHOLD): EdgeProximity {
  const left = Math.max(0, bar.left - wa.x)
  const right = Math.max(0, wa.x + wa.width - bar.right)
  const edge = Math.min(left, right)
  if (edge > threshold) return { edge: 'none', distance: edge }
  return { edge: left <= right ? 'left' : 'right', distance: edge }
}

/** 长条的屏幕范围（水平方向）：长条在窗口内水平居中（card / recording / error 一致）。 */
export function barSpan(b: Rect, mainWidth: number): { left: number; right: number } {
  const center = b.x + b.width / 2
  return { left: center - mainWidth / 2, right: center + mainWidth / 2 }
}

// ---- 竖排（贴左 / 贴右）----
//
// 朝向由拖动时的「指针位置」决定：指针离当前显示器 workArea 左 / 右边 ≤ 64 进入竖排，贴靠后 > 120 才切回横排
// （64 ~ 120 之间是迟滞带，不来回抖动）。
// 竖排窗口紧贴 workArea 的左 / 右边（外侧留白 = 长条离屏幕边的 16px），长条在窗口里靠外侧；
// 内侧给抽屉 / 提示 / 出错卡。竖排锚点 = 长条底边的屏幕 y（录制态向上加高，底边不动）。

/** 指针离边 ≤ 此值进入竖排 */
export const VERTICAL_ENTER = 64
/** 处于竖排时，指针离贴靠边 > 此值切回横排 */
export const VERTICAL_EXIT = 120
/** 竖排长条离屏幕边（以及上下离 workArea）的距离 */
export const VERTICAL_MARGIN = 16
/** 竖排窗口的留白：外侧恰为长条离屏幕边的距离；内侧、上下与长条留白相同（窗口不超出 workArea） */
export const VPAD = { outer: VERTICAL_MARGIN, inner: 24, top: VERTICAL_MARGIN, bottom: VERTICAL_MARGIN }
/** 窗口上下允许超出 workArea 的量：mac 不允许窗口伸进菜单栏（实测被夹回），所以上下留白就是 16，不超出 */
export const VERTICAL_OVERHANG = 0

/** 拖回默认位置的吸附：水平离默认 ≤ 80，且长条底边离 workArea 底 ≤ 48 */
export const SNAP_X = 80
export const SNAP_BOTTOM = 48

export type VerticalSide = 'left' | 'right'

export function isVertical(o: HudOrientation): boolean {
  return o !== 'horizontal'
}

export function sideOf(o: HudOrientation): VerticalSide | null {
  return o === 'vertical-left' ? 'left' : o === 'vertical-right' ? 'right' : null
}

/** 按指针位置决定下一个朝向（带迟滞）。px 是指针的屏幕 x，wa 是指针所在显示器的 workArea。 */
export function nextOrientation(prev: HudOrientation, px: number, wa: Rect): HudOrientation {
  const toLeft = px - wa.x
  const toRight = wa.x + wa.width - px
  if (prev === 'vertical-left' && toLeft <= VERTICAL_EXIT) return prev
  if (prev === 'vertical-right' && toRight <= VERTICAL_EXIT) return prev
  if (toLeft <= VERTICAL_ENTER || toRight <= VERTICAL_ENTER) return toLeft <= toRight ? 'vertical-left' : 'vertical-right'
  return 'horizontal'
}

/** 竖排窗口尺寸 = 内容 + 留白 */
export function verticalWindowSize(contentWidth: number, contentHeight: number): Size {
  return {
    width: Math.ceil(contentWidth) + VPAD.outer + VPAD.inner,
    height: Math.ceil(contentHeight) + VPAD.top + VPAD.bottom
  }
}

/** 把长条底边夹进 workArea：长条上下离 workArea ≥ 16；向上加高放不下时整体下移（顶部极限保护）。 */
export function clampBarBottom(bottom: number, barHeight: number, wa: Rect): number {
  const max = wa.y + wa.height - VERTICAL_MARGIN
  const min = wa.y + VERTICAL_MARGIN + barHeight
  return min > max ? max : Math.max(min, Math.min(bottom, max))
}

/** 指针 y → 长条底边（长条纵向中心跟随指针） */
export function barBottomFromPointer(py: number, barHeight: number): number {
  return py + barHeight / 2
}

export interface VerticalPlacement {
  rect: Rect
  /** 夹取后的长条底边（屏幕 y） */
  bottom: number
  /** 窗口被夹进工作区后，长条在窗口里要反向补偿的位移（让长条留在原屏幕位置，被夹的是抽屉） */
  barShift: number
}

/**
 * 竖排窗口 bounds。
 * barHeight/barOffset：长条高度、长条顶边相对内容顶边的偏移（抽屉比长条高时长条在内容里垂直居中）。
 * size：窗口尺寸（含留白）。
 */
export function placeVertical(p: {
  side: VerticalSide
  bottom: number
  barHeight: number
  barOffset: number
  size: Size
  wa: Rect
}): VerticalPlacement {
  const { wa } = p
  const bottom = clampBarBottom(p.bottom, p.barHeight, wa)
  const barTop = bottom - p.barHeight
  const idealY = barTop - VPAD.top - p.barOffset
  const width = Math.min(p.size.width, wa.width)
  const height = Math.min(p.size.height, wa.height + VERTICAL_OVERHANG * 2)
  const x = p.side === 'right' ? wa.x + wa.width - width : wa.x
  const minY = wa.y - VERTICAL_OVERHANG
  const maxY = wa.y + wa.height + VERTICAL_OVERHANG - height
  const y = Math.max(minY, Math.min(Math.round(idealY), maxY))
  return { rect: { x, y, width, height }, bottom, barShift: Math.round(idealY) - y }
}

/** 竖排锚点：长条底边的屏幕 y，贴哪一侧，所在显示器。 */
export interface VerticalAnchor {
  side: VerticalSide
  bottom: number
  displayId: number
}

/** 横排松手时：水平离默认 ≤ 80 且长条底边离 workArea 底 ≤ 48 → 吸附回默认位置。anchor 是松手后的锚点。 */
export function shouldSnapToDefault(anchor: HudAnchor, mode: HudMode, wa: Rect, mainWidth: number): boolean {
  const d = defaultAnchor(mode, wa, anchor.displayId, mainWidth)
  return Math.abs(anchor.x - d.x) <= SNAP_X && wa.y + wa.height - anchor.bottom <= SNAP_BOTTOM
}
