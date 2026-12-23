// 时间轴的纯函数：时间 ↔ 像素、刻度步长、吸附、片段拖动约束、片段排布。
// 不依赖 DOM / Vue，便于单测。时间单位秒，像素是轨道内容区（不含 1px 边框）的横向像素。

/** 时间轴缩放档位（handoff §4.2） */
export const ZOOM_LEVELS = [1, 2, 4, 8] as const
/** 片段最小可视宽度（px） */
export const MIN_BLOCK_PX = 16
/** 片段宽度 ≥ 此值才在块内显示倍数文字 */
export const LABEL_MIN_PX = 44
/** 吸附步长（秒） */
export const SNAP_STEP = 0.1

export interface Viewport {
  /** 录制总时长（秒） */
  duration: number
  /** 缩放档位（1 = 100%） */
  level: number
  /** 可视区域左边缘对应的时间 */
  viewStart: number
  /** 轨道内容区宽度（px） */
  width: number
}

export const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))

export function visibleDuration(duration: number, level: number): number {
  return level > 0 ? duration / level : duration
}

/** 每秒多少像素 */
export function pxPerSecond(vp: Viewport): number {
  const vis = visibleDuration(vp.duration, vp.level)
  return vis > 0 ? vp.width / vis : 0
}

export function timeToX(t: number, vp: Viewport): number {
  return (t - vp.viewStart) * pxPerSecond(vp)
}

export function xToTime(x: number, vp: Viewport): number {
  const pps = pxPerSecond(vp)
  return pps > 0 ? vp.viewStart + x / pps : vp.viewStart
}

/** 把视野左边缘夹在 [0, duration - 可视时长] */
export function clampViewStart(viewStart: number, duration: number, level: number): number {
  return clamp(viewStart, 0, Math.max(0, duration - visibleDuration(duration, level)))
}

/** 下一档 / 上一档缩放；到头返回原值 */
export function stepLevel(level: number, dir: 1 | -1): number {
  const i = ZOOM_LEVELS.findIndex((l) => l >= level)
  const cur = i < 0 ? ZOOM_LEVELS.length - 1 : i
  return ZOOM_LEVELS[clamp(cur + dir, 0, ZOOM_LEVELS.length - 1)]
}

/**
 * 以时刻 anchor 为锚点换档：anchor 在可视区域里的相对位置（0..1）保持不变。
 * 返回新的 viewStart。
 */
export function anchoredViewStart(
  anchor: number,
  oldVp: Pick<Viewport, 'duration' | 'level' | 'viewStart'>,
  newLevel: number
): number {
  const oldVis = visibleDuration(oldVp.duration, oldVp.level)
  const frac = oldVis > 0 ? clamp((anchor - oldVp.viewStart) / oldVis, 0, 1) : 0
  const newVis = visibleDuration(oldVp.duration, newLevel)
  return clampViewStart(anchor - frac * newVis, oldVp.duration, newLevel)
}

/** 主刻度间隔（秒），按可视时长（handoff §4.1） */
export function tickStep(visible: number): number {
  if (visible <= 15) return 2
  if (visible <= 25) return 5
  if (visible <= 45) return 10
  if (visible <= 120) return 15
  if (visible <= 300) return 30
  if (visible <= 900) return 60
  if (visible <= 3600) return 300
  return 600
}

/** 可视区域内的刻度时刻（step 的整数倍） */
export function buildTicks(viewStart: number, visible: number, step: number, duration: number): number[] {
  const out: number[] = []
  if (step <= 0) return out
  const end = Math.min(viewStart + visible, duration)
  for (let k = Math.max(0, Math.ceil(viewStart / step - 1e-9)); k * step <= end + 1e-9; k++) {
    out.push(Math.round(k * step * 1000) / 1000)
  }
  return out
}

const pad2 = (n: number): string => String(n).padStart(2, '0')

/** 刻度文字：mm:ss；录制超过 1 小时用 h:mm:ss */
export function formatTick(t: number, withHours: boolean): string {
  const s = Math.max(0, Math.round(t))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  return withHours ? `${h}:${pad2(m)}:${pad2(sec)}` : `${pad2(Math.floor(s / 60))}:${pad2(sec)}`
}

/** 吸附到 0.1 秒 */
export function snap(t: number, step = SNAP_STEP): number {
  return Math.round(t / step) * step
}

/** 去掉浮点误差（0.1 + 0.2 之类）：保留 3 位小数 */
export const tidy = (t: number): number => Math.round(t * 1000) / 1000

/** 夹到 [lo, hi] 后取整到毫秒；取整越界就用边界的精确值。lo > hi（放不下）时取 hi */
const clampTidy = (v: number, lo: number, hi: number): number =>
  clamp(tidy(clamp(v, lo, hi)), Math.min(lo, hi), hi)

/** 只抹掉浮点误差，不改变非整毫秒的值 */
const denoise = (v: number): number => (Math.abs(tidy(v) - v) < 1e-9 ? tidy(v) : v)

export interface Span {
  start: number
  end: number
}

export interface Bounds {
  lo: number
  hi: number
}

/**
 * 片段可活动的范围：前一个片段的结束 ~ 后一个片段的开始，再与裁剪范围取交。
 * 片段已经伸出裁剪范围时保留它现有的伸出部分（不会因此被迫缩短）。
 */
export function zoomBounds(zooms: (Span & { id: string })[], id: string, trim: Span): Bounds {
  const z = zooms.find((x) => x.id === id)
  if (!z) return { lo: trim.start, hi: trim.end }
  let lo = Math.min(trim.start, z.start)
  let hi = Math.max(trim.end, z.end)
  for (const o of zooms) {
    if (o.id === id) continue
    if (o.start < z.start) lo = Math.max(lo, o.end)
    else hi = Math.min(hi, o.start)
  }
  return { lo, hi }
}

/** 整体平移：长度不变，吸附 0.1s（grid=false 时不吸附，键盘微调用），碰到边界停住 */
export function clampMove(z: Span, delta: number, b: Bounds, grid = true): Span {
  const len = z.end - z.start
  if (b.hi - b.lo < len) return { start: z.start, end: z.end }
  const max = b.hi - len
  const start = Math.max(b.lo, clampTidy(grid ? snap(z.start + delta) : z.start + delta, b.lo, max))
  // 顶到上界时终点直接取 b.hi，避免 (hi - len) + len 的误差
  return { start, end: start >= max ? b.hi : Math.min(b.hi, denoise(start + len)) }
}

/** 拖起点：吸附，不短于 minLen，不越过下界 */
export function clampResizeStart(z: Span, newStart: number, b: Bounds, minLen: number): Span {
  const start = clampTidy(snap(newStart), Math.min(b.lo, z.start), z.end - minLen)
  return { start, end: z.end }
}

/** 拖终点：吸附，不短于 minLen，不越过上界 */
export function clampResizeEnd(z: Span, newEnd: number, b: Bounds, minLen: number, grid = true): Span {
  const end = clampTidy(grid ? snap(newEnd) : newEnd, z.start + minLen, Math.max(b.hi, z.end))
  return { start: z.start, end }
}

/** 拖裁剪起点 */
export function clampTrimStart(v: number, trim: Span, minLen: number): Span {
  return { start: clampTidy(snap(v), 0, trim.end - minLen), end: trim.end }
}

/** 拖裁剪终点 */
export function clampTrimEnd(v: number, trim: Span, duration: number, minLen: number): Span {
  return { start: trim.start, end: clampTidy(snap(v), trim.start + minLen, duration) }
}

export interface BlockRect {
  id: string
  left: number
  width: number
  /** 理论宽度（未做最小宽度处理）小于 LABEL_MIN_PX */
  narrow: boolean
}

/**
 * 片段排布：理论宽度不足 MIN_BLOCK_PX 的撑到 16px（以中点居中），但不压到相邻片段的实际范围。
 * zooms 需按 start 升序。
 */
export function layoutBlocks(zooms: (Span & { id: string })[], vp: Viewport): BlockRect[] {
  const pps = pxPerSecond(vp)
  const raw = zooms.map((z) => ({
    id: z.id,
    left: timeToX(z.start, vp),
    width: (z.end - z.start) * pps
  }))
  return raw.map((r, i) => {
    let { left, width } = r
    if (width < MIN_BLOCK_PX) {
      const mid = left + width / 2
      let l = mid - MIN_BLOCK_PX / 2
      let rr = mid + MIN_BLOCK_PX / 2
      const prevRight = i > 0 ? raw[i - 1].left + raw[i - 1].width : -Infinity
      const nextLeft = i < raw.length - 1 ? raw[i + 1].left : Infinity
      if (l < prevRight) {
        l = prevRight
        rr = l + MIN_BLOCK_PX
      }
      if (rr > nextLeft) {
        rr = Math.max(nextLeft, left + width)
        l = Math.max(prevRight, rr - MIN_BLOCK_PX)
      }
      left = l
      width = rr - l
    }
    return { id: r.id, left, width, narrow: r.width < LABEL_MIN_PX }
  })
}

/** 块内是否显示倍数文字（按渲染后的像素宽） */
export function showsLabel(widthPx: number): boolean {
  return widthPx >= LABEL_MIN_PX
}

/** 滚动条缩略滑块：{left, width} 都是 0..1 的比例 */
export function scrollThumb(duration: number, level: number, viewStart: number): { left: number; width: number } {
  if (duration <= 0) return { left: 0, width: 1 }
  const width = 1 / Math.max(1, level)
  return { left: clamp(viewStart / duration, 0, 1 - width), width }
}
