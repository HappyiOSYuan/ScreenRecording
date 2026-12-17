import type { ClickEvent, CursorSample } from './types'

/** 预计算好的光标时间线：固定步长，按下标取值，任意次序取样结果一致。 */
export interface CursorTrack {
  /** 第 0 步对应的时间（秒），等于首个采样的 t，可能为负 */
  t0: number
  dt: number
  count: number
  x: Float64Array
  y: Float64Array
  pressed: Uint8Array
}

export interface CursorTrackOptions {
  /** 0..1；0 = 原样，越大越平滑 */
  smoothing: number
  /** 重采样步长（秒），默认 1/240 */
  dt?: number
}

export const CURSOR_TRACK_DT = 1 / 240
/** smoothing = 1 时的低通时间常数（秒） */
const MAX_TAU = 0.12

/**
 * 固定步长重采样 + 平滑。
 * 重采样：在原始采样之间线性插值，首个采样之前/末个采样之后取端点。
 * 平滑：一阶低通（指数平滑）正向再反向各跑一遍（零相位），时间常数 tau = smoothing * 0.12s。
 * 因为是预计算，可以用反向遍历消除滞后，光标不会比点击位置慢半拍。smoothing = 0 时不滤波。
 * pressed 取「时间 ≤ 该步的最后一个采样」的 buttons 是否非零。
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
      pressed: new Uint8Array(0)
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

  if (smoothing > 0 && count > 1) {
    const tau = smoothing * MAX_TAU
    const alpha = dt / (tau + dt)
    for (const arr of [x, y]) {
      for (let i = 1; i < count; i++) arr[i] = arr[i - 1] + alpha * (arr[i] - arr[i - 1])
      for (let i = count - 2; i >= 0; i--) arr[i] = arr[i + 1] + alpha * (arr[i] - arr[i + 1])
    }
  }
  return { t0, dt, count, x, y, pressed }
}

export interface CursorPoint {
  x: number
  y: number
  pressed: boolean
}

/** 取 t 时刻的光标位置；两步之间线性插值，超出范围取端点。空轨迹返回 (0,0)。 */
export function sampleCursor(track: CursorTrack, t: number): CursorPoint {
  if (track.count === 0) return { x: 0, y: 0, pressed: false }
  const f = (t - track.t0) / track.dt
  if (f <= 0) return { x: track.x[0], y: track.y[0], pressed: track.pressed[0] === 1 }
  const last = track.count - 1
  if (f >= last) return { x: track.x[last], y: track.y[last], pressed: track.pressed[last] === 1 }
  const i = Math.floor(f)
  const u = f - i
  return {
    x: track.x[i] + (track.x[i + 1] - track.x[i]) * u,
    y: track.y[i] + (track.y[i + 1] - track.y[i]) * u,
    pressed: track.pressed[i] === 1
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
