import type { ClickEvent, CursorSample, CursorSettings, RecordingMeta, ShapeEvent, Telemetry } from './types'

/** 预计算好的光标时间线：固定步长，按下标取值，任意次序取样结果一致。 */
export interface CursorTrack {
  /** 第 0 步对应的时间（秒），等于首个采样的 t，可能为负 */
  t0: number
  dt: number
  count: number
  x: Float64Array
  y: Float64Array
  pressed: Uint8Array
  /** 每步的样式（图像 id）；-1 = 箭头 */
  shape: Int32Array
  /** 每步的不透明度 0..1 */
  alpha: Float64Array
}

export interface CursorTrackOptions {
  /** 0..1；0 = 原样，越大越平滑 */
  smoothing: number
  /** 重采样步长（秒），默认 1/240 */
  dt?: number
  /** 点击事件（按 t 排序）：按下到松开期间贴合真实位置 */
  clicks?: ClickEvent[]
  /** 样式变化（按 t 排序） */
  shapes?: ShapeEvent[]
  /** 静止时淡出 */
  hideWhenIdle?: boolean
  /** 点 → 源像素（meta.scale），静止判断的移动阈值用；默认 1 */
  pointScale?: number
}

/** 预览和导出都用这一个函数组装参数，保证两边一致。 */
export function cursorTrackOptions(
  telemetry: Telemetry,
  cursor: Pick<CursorSettings, 'smoothing' | 'hideWhenIdle'>,
  meta: Pick<RecordingMeta, 'scale'>
): CursorTrackOptions {
  return {
    smoothing: cursor.smoothing,
    clicks: telemetry.clicks,
    shapes: telemetry.shapes,
    hideWhenIdle: cursor.hideWhenIdle,
    pointScale: meta.scale
  }
}

export const CURSOR_TRACK_DT = 1 / 240
/** smoothing = 1 时的低通时间常数（秒） */
const MAX_TAU = 0.12
/** 按下前、松开后在平滑位置和真实位置之间过渡的时长（秒） */
export const SNAP_RAMP = 0.1
/** 静止多久开始淡出（秒） */
export const IDLE_DELAY = 3
export const IDLE_FADE_OUT = 0.3
/** 下次移动或点击之前多久开始淡入（秒） */
export const IDLE_FADE_IN = 0.2
/** 静止判断：偏离静止起点超过这么多点才算移动 */
export const IDLE_MOVE_POINTS = 2
/** 应用隐藏 / 显示光标的淡出淡入时长（秒） */
export const HIDE_FADE = 0.08

interface Interval {
  s: number
  e: number
}

const smoothstep = (u: number): number => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u))

/** 按起点排序并合并重叠的区间 */
function mergeIntervals(list: Interval[]): Interval[] {
  list.sort((a, b) => a.s - b.s)
  const out: Interval[] = []
  for (const iv of list) {
    const last = out[out.length - 1]
    if (last && iv.s <= last.e) last.e = Math.max(last.e, iv.e)
    else out.push({ s: iv.s, e: iv.e })
  }
  return out
}

/**
 * 按键按住的时间段：down/up 事件配对（缺 up 的一直到末尾），再并上位置采样里 buttons 非零的连续段。
 */
function pressIntervals(samples: CursorSample[], clicks: ClickEvent[]): Interval[] {
  const list: Interval[] = []
  const open = new Map<number, number>()
  for (const c of clicks) {
    const s = open.get(c.button)
    if (c.type === 'down') {
      if (s !== undefined) list.push({ s, e: s })
      open.set(c.button, c.t)
    } else {
      list.push({ s: s ?? c.t, e: c.t })
      open.delete(c.button)
    }
  }
  for (const s of open.values()) list.push({ s, e: Infinity })

  let run: Interval | null = null
  for (const p of samples) {
    if (p.buttons === 0) run = null
    else if (run) run.e = p.t
    else list.push((run = { s: p.t, e: p.t }))
  }
  return mergeIntervals(list)
}

/** 鼠标移动的时间段：偏离静止起点超过 threshold 像素，算从上一个采样时刻开始动。 */
function moveIntervals(samples: CursorSample[], press: Interval[], threshold: number): Interval[] {
  const out: Interval[] = []
  let anchor = samples[0]
  let k = 0
  for (let i = 1; i < samples.length; i++) {
    const p = samples[i]
    let released = false
    while (k < press.length && press[k].e < p.t) {
      k++
      released = true
    }
    if (k < press.length && press[k].s <= p.t) {
      anchor = p
      continue
    }
    // 刚松开：以松开前最后的位置为静止起点
    if (released) anchor = samples[i - 1]
    const dx = p.x - anchor.x
    const dy = p.y - anchor.y
    if (dx * dx + dy * dy <= threshold * threshold) continue
    anchor = p
    const from = samples[i - 1].t
    const last = out[out.length - 1]
    if (last && from <= last.e) last.e = p.t
    else out.push({ s: from, e: p.t })
  }
  return out
}

/** 点击贴合：把平滑后的位置按贴合程度拉回真实位置；相邻过渡取较大值。 */
function snapToRaw(
  x: Float64Array,
  y: Float64Array,
  rawX: Float64Array,
  rawY: Float64Array,
  press: Interval[],
  t0: number,
  dt: number
): void {
  const count = x.length
  const weight = new Float64Array(count)
  const ramp = Math.max(SNAP_RAMP - dt, 1e-9)
  for (const iv of press) {
    const from = Math.max(0, Math.ceil((iv.s - SNAP_RAMP - t0) / dt))
    const to = Math.min(count - 1, Math.floor((iv.e + SNAP_RAMP - t0) / dt))
    for (let i = from; i <= to; i++) {
      const t = t0 + i * dt
      const d = t < iv.s ? iv.s - t : t > iv.e ? t - iv.e : 0
      // 区间两侧各多贴一步，任意时刻插值取样时区间内都完全贴合
      const w = d <= dt ? 1 : smoothstep((SNAP_RAMP - d) / ramp)
      if (w > weight[i]) weight[i] = w
    }
  }
  for (let i = 0; i < count; i++) {
    const w = weight[i]
    if (w === 0) continue
    x[i] = w === 1 ? rawX[i] : x[i] + (rawX[i] - x[i]) * w
    y[i] = w === 1 ? rawY[i] : y[i] + (rawY[i] - y[i]) * w
  }
}

/** 静止淡出：activity（移动或按键）之间超过 IDLE_DELAY 的空档里降低不透明度。 */
function fadeIdle(alpha: Float64Array, activity: Interval[], t0: number, dt: number): void {
  const count = alpha.length
  const fadeIn = Math.max(IDLE_FADE_IN - dt, 1e-9)
  const fill = (from: number, to: number): void => {
    if (to - from <= IDLE_DELAY) return
    const start = from + IDLE_DELAY
    const first = Math.max(0, Math.ceil((start - t0) / dt))
    const last = Math.min(count - 1, Math.floor((to - t0) / dt))
    for (let i = first; i <= last; i++) {
      const t = t0 + i * dt
      const out = 1 - smoothstep((t - start) / IDLE_FADE_OUT)
      // 提前一步完成淡入，移动开始的时刻取样正好是 1
      const back = to === Infinity ? 0 : smoothstep((t - (to - IDLE_FADE_IN)) / fadeIn)
      alpha[i] = Math.max(out, back)
    }
  }
  let from = t0
  for (const iv of activity) {
    fill(from, iv.s)
    from = Math.max(from, iv.e)
  }
  fill(from, Infinity)
}

/** 样式与应用隐藏（events 非空）：第一条之前沿用第一条的状态；样式立即切换；隐藏 / 显示用 HIDE_FADE 过渡，隐藏优先于静止淡出的结果。 */
function applyShapes(
  shape: Int32Array,
  alpha: Float64Array,
  events: ShapeEvent[],
  t0: number,
  dt: number
): void {
  let k = 0
  let id = -1
  let hidden = false
  const advance = (t: number): void => {
    for (; k < events.length && events[k].t <= t; k++) {
      const e = events[k]
      hidden = e.hidden
      // 隐藏期间保留原样式，淡出时不跳变
      if (!e.hidden) id = e.id ?? -1
    }
  }
  // 第一条样式可能比首个位置采样晚几毫秒：之前的时间沿用它的状态，不产生过渡
  hidden = events[0].hidden
  if (!hidden) id = events[0].id ?? -1
  advance(t0)
  let visible = hidden ? 0 : 1 // 过渡进度
  const step = dt / HIDE_FADE
  for (let i = 0; i < shape.length; i++) {
    // 先按上一步的状态推进过渡，再读本步事件：过渡正好从事件时刻开始
    if (i > 0) {
      const target = hidden ? 0 : 1
      if (Math.abs(target - visible) <= step + 1e-9) visible = target
      else visible += target > visible ? step : -step
    }
    advance(t0 + i * dt)
    shape[i] = id
    if (visible < 1) alpha[i] = Math.min(alpha[i], smoothstep(visible))
  }
}

/**
 * 固定步长重采样 + 平滑。
 * 重采样：在原始采样之间线性插值，首个采样之前/末个采样之后取端点。
 * 平滑：一阶低通（指数平滑）正向再反向各跑一遍（零相位），时间常数 tau = smoothing * 0.12s。
 * 因为是预计算，可以用反向遍历消除滞后，光标不会比点击位置慢半拍。smoothing = 0 时不滤波。
 * pressed 取「时间 ≤ 该步的最后一个采样」的 buttons 是否非零。
 * 点击和拖拽期间（clicks 与采样的 buttons）贴合真实位置；shape / alpha 见 applyShapes、fadeIdle。
 * 结果只由参数决定；耗时与采样数、时长成线性。
 */
export function buildCursorTrack(
  samples: CursorSample[],
  opts: CursorTrackOptions = { smoothing: 0 }
): CursorTrack {
  const dt = opts.dt ?? CURSOR_TRACK_DT
  const smoothing = Math.min(1, Math.max(0, opts.smoothing))
  if (samples.length === 0) {
    return {
      t0: 0,
      dt,
      count: 0,
      x: new Float64Array(0),
      y: new Float64Array(0),
      pressed: new Uint8Array(0),
      shape: new Int32Array(0),
      alpha: new Float64Array(0)
    }
  }
  const t0 = samples[0].t
  const tEnd = samples[samples.length - 1].t
  const count = Math.max(1, Math.floor((tEnd - t0) / dt + 1e-9) + 1)
  const x = new Float64Array(count)
  const y = new Float64Array(count)
  const pressed = new Uint8Array(count)

  let k = 0 // samples[k].t <= t < samples[k+1].t
  for (let i = 0; i < count; i++) {
    const t = t0 + i * dt
    while (k + 1 < samples.length && samples[k + 1].t <= t) k++
    const a = samples[k]
    const b = samples[k + 1]
    if (b && b.t > a.t) {
      const f = (t - a.t) / (b.t - a.t)
      x[i] = a.x + (b.x - a.x) * f
      y[i] = a.y + (b.y - a.y) * f
    } else {
      x[i] = a.x
      y[i] = a.y
    }
    pressed[i] = a.buttons !== 0 ? 1 : 0
  }

  const press = pressIntervals(samples, opts.clicks ?? [])

  if (smoothing > 0 && count > 1) {
    const rawX = x.slice()
    const rawY = y.slice()
    const tau = smoothing * MAX_TAU
    const alpha = dt / (tau + dt)
    for (const arr of [x, y]) {
      for (let i = 1; i < count; i++) arr[i] = arr[i - 1] + alpha * (arr[i] - arr[i - 1])
      for (let i = count - 2; i >= 0; i--) arr[i] = arr[i + 1] + alpha * (arr[i] - arr[i + 1])
    }
    snapToRaw(x, y, rawX, rawY, press, t0, dt)
  }

  const shape = new Int32Array(count).fill(-1)
  const alpha = new Float64Array(count).fill(1)
  if (opts.hideWhenIdle) {
    const threshold = IDLE_MOVE_POINTS * (opts.pointScale ?? 1)
    const activity = mergeIntervals([...press, ...moveIntervals(samples, press, threshold)])
    fadeIdle(alpha, activity, t0, dt)
  }
  if (opts.shapes?.length) applyShapes(shape, alpha, opts.shapes, t0, dt)
  return { t0, dt, count, x, y, pressed, shape, alpha }
}

export interface CursorPoint {
  x: number
  y: number
  pressed: boolean
  /** 图像 id；null = 箭头 */
  shape: number | null
  /** 不透明度 0..1 */
  alpha: number
}

/** 取 t 时刻的光标；位置和不透明度在两步之间线性插值，超出范围取端点。空轨迹返回 (0,0)。 */
export function sampleCursor(track: CursorTrack, t: number): CursorPoint {
  if (track.count === 0) return { x: 0, y: 0, pressed: false, shape: null, alpha: 1 }
  const last = track.count - 1
  const f = Math.min(last, Math.max(0, (t - track.t0) / track.dt))
  const i = Math.floor(f)
  const j = Math.min(last, i + 1)
  const u = f - i
  return {
    x: track.x[i] + (track.x[j] - track.x[i]) * u,
    y: track.y[i] + (track.y[j] - track.y[i]) * u,
    pressed: track.pressed[i] === 1,
    shape: track.shape[i] < 0 ? null : track.shape[i],
    alpha: track.alpha[i] + (track.alpha[j] - track.alpha[i]) * u
  }
}

export interface Ripple {
  x: number
  y: number
  /** 0..1 */
  progress: number
}

/** t 时刻仍在播放的点击涟漪（只算 down 事件）。clicks 须按 t 排序。 */
export function activeRipples(
  clicks: ClickEvent[],
  t: number,
  opts: { duration: number } = { duration: 0.5 }
): Ripple[] {
  // 二分：第一个 clicks[i].t > t
  let lo = 0
  let hi = clicks.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (clicks[mid].t > t) hi = mid
    else lo = mid + 1
  }
  const out: Ripple[] = []
  for (let i = lo - 1; i >= 0; i--) {
    const c = clicks[i]
    const age = t - c.t
    if (age >= opts.duration) break
    if (c.type === 'down') out.push({ x: c.x, y: c.y, progress: age / opts.duration })
  }
  return out.reverse()
}
