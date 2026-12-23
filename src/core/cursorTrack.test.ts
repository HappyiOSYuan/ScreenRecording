import { describe, expect, it } from 'vitest'
import { fixtureCursorText } from './__fixtures__/load'
import { activeRipples, buildCursorTrack, sampleCursor } from './cursorTrack'
import { parseCursorJsonl } from './telemetry'
import type { ClickEvent, CursorSample, ShapeEvent } from './types'

describe('cursorTrack', () => {
  const tel = parseCursorJsonl(fixtureCursorText())

  it('smoothing=0：栅格点与原始折线完全一致，原采样时刻误差 < 1px', () => {
    const track = buildCursorTrack(tel.samples, { smoothing: 0 })
    const s = tel.samples
    // 栅格点 vs 原始折线
    let k = 0
    for (let i = 0; i < track.count; i += 7) {
      const t = track.t0 + i * track.dt
      while (k + 1 < s.length && s[k + 1].t <= t) k++
      const a = s[k]
      const b = s[k + 1]
      const f = b ? (t - a.t) / (b.t - a.t) : 0
      const x = b ? a.x + (b.x - a.x) * f : a.x
      expect(track.x[i]).toBeCloseTo(x, 6)
    }
    // fixture 里有瞬移（相邻采样相差数百像素），瞬移处插值本来就不同，跳过
    for (let i = 1; i < s.length - 1; i++) {
      const p = s[i]
      if (Math.abs(p.x - s[i - 1].x) > 50 || Math.abs(s[i + 1].x - p.x) > 50) continue
      if (Math.abs(p.y - s[i - 1].y) > 50 || Math.abs(s[i + 1].y - p.y) > 50) continue
      const c = sampleCursor(track, p.t)
      expect(Math.abs(c.x - p.x)).toBeLessThan(1)
      expect(Math.abs(c.y - p.y)).toBeLessThan(1)
    }
  })

  it('平滑后更平：smoothing 越大，加速度总量越小；首尾保持', () => {
    const roughness = (smoothing: number): number => {
      const tr = buildCursorTrack(tel.samples, { smoothing })
      let sum = 0
      for (let i = 2; i < tr.count; i++) sum += Math.abs(tr.x[i] - 2 * tr.x[i - 1] + tr.x[i - 2])
      return sum
    }
    expect(roughness(0.5)).toBeLessThanOrEqual(roughness(0))
    expect(roughness(1)).toBeLessThanOrEqual(roughness(0.5))
  })

  it('超范围取端点；空轨迹不崩', () => {
    const track = buildCursorTrack(tel.samples, { smoothing: 0.3 })
    expect(sampleCursor(track, -100)).toEqual(sampleCursor(track, track.t0))
    expect(sampleCursor(track, 1e6).x).toBe(track.x[track.count - 1])
    expect(sampleCursor(buildCursorTrack([], { smoothing: 0 }), 1)).toEqual({ x: 0, y: 0, pressed: false, shape: null, alpha: 1 })
  })

  it('pressed 取最近一个采样的按键状态', () => {
    const track = buildCursorTrack(
      [
        { t: 0, x: 0, y: 0, buttons: 0 },
        { t: 1, x: 10, y: 0, buttons: 1 },
        { t: 2, x: 20, y: 0, buttons: 0 }
      ],
      { smoothing: 0 }
    )
    expect(sampleCursor(track, 0.5).pressed).toBe(false)
    expect(sampleCursor(track, 1.5).pressed).toBe(true)
    expect(sampleCursor(track, 2).pressed).toBe(false)
  })
})

describe('activeRipples', () => {
  const clicks: ClickEvent[] = [
    { t: 1, type: 'down', button: 0, x: 10, y: 20, buttons: 1 },
    { t: 1.1, type: 'up', button: 0, x: 10, y: 20, buttons: 0 },
    { t: 1.3, type: 'down', button: 0, x: 30, y: 40, buttons: 1 }
  ]
  it('起止：按下时 progress=0，0.5s 后消失；up 不算', () => {
    expect(activeRipples(clicks, 0.99)).toEqual([])
    expect(activeRipples(clicks, 1)).toEqual([{ x: 10, y: 20, progress: 0 }])
    const r = activeRipples(clicks, 1.4)
    expect(r).toHaveLength(2)
    expect(r[0].progress).toBeCloseTo(0.8, 6)
    expect(r[1].progress).toBeCloseTo(0.2, 6)
    expect(activeRipples(clicks, 1.5)).toHaveLength(1)
    expect(activeRipples(clicks, 1.8)).toEqual([])
  })
})

/** 120Hz 采样；pos(t) 给出位置 */
function record(duration: number, pos: (t: number) => [number, number], buttons: (t: number) => number = () => 0): CursorSample[] {
  return Array.from({ length: Math.round(duration * 120) + 1 }, (_, i) => {
    const t = i / 120
    const [x, y] = pos(t)
    return { t, x, y, buttons: buttons(t) }
  })
}
const click = (down: number, up?: number): ClickEvent[] => {
  const list: ClickEvent[] = [{ t: down, type: 'down', button: 0, x: 0, y: 0, buttons: 1 }]
  if (up !== undefined) list.push({ t: up, type: 'up', button: 0, x: 0, y: 0, buttons: 0 })
  return list
}
/** 弯折很多的路径，平滑后明显偏离 */
const zigzag = (t: number): [number, number] => [Math.abs(((t * 900) % 600) - 300), 200 * Math.sin(t * 9)]

/** 最大偏差：[from, to] 内平滑轨迹与真实轨迹（smoothing 0）之差 */
function maxDeviation(samples: CursorSample[], clicks: ClickEvent[], from: number, to: number): number {
  const smooth = buildCursorTrack(samples, { smoothing: 1, clicks })
  const raw = buildCursorTrack(samples, { smoothing: 0 })
  let max = 0
  for (let t = from; t <= to; t += 0.0013) {
    const a = sampleCursor(smooth, t)
    const b = sampleCursor(raw, t)
    max = Math.max(max, Math.abs(a.x - b.x), Math.abs(a.y - b.y))
  }
  return max
}

describe('点击贴合', () => {
  const samples = record(6, zigzag)

  it('短于一个采样间隔的点击、点击与拖拽期间偏差 ≤ 1 像素', () => {
    expect(maxDeviation(samples, [], 0.5, 5.5)).toBeGreaterThan(20)
    expect(maxDeviation(samples, click(2.0021, 2.0047), 2.0021, 2.0047)).toBeLessThanOrEqual(1)
    expect(maxDeviation(samples, click(1.503, 3.207), 1.503, 3.207)).toBeLessThanOrEqual(1)
  })

  it('只有采样 buttons（没有点击事件）的拖拽也贴合', () => {
    const drag = record(6, zigzag, (t) => (t >= 2 && t <= 3 ? 1 : 0))
    expect(maxDeviation(drag, [], 2, 3)).toBeLessThanOrEqual(1)
  })

  it('过渡之外与旧算法逐值一致；过渡单调且介于两者之间', () => {
    /** 1.2 的算法：线性重采样 + 正反向低通 */
    const legacy = (arr: Float64Array, dt: number): Float64Array => {
      const out = arr.slice()
      const k = dt / (0.5 * 0.12 + dt)
      for (let i = 1; i < out.length; i++) out[i] = out[i - 1] + k * (out[i] - out[i - 1])
      for (let i = out.length - 2; i >= 0; i--) out[i] = out[i + 1] + k * (out[i] - out[i + 1])
      return out
    }
    const raw = buildCursorTrack(samples, { smoothing: 0 })
    const old = legacy(raw.x, raw.dt)
    const track = buildCursorTrack(samples, { smoothing: 0.5, clicks: click(3, 3.1) })
    for (let i = 0; i < track.count; i++) {
      const t = i * track.dt
      if (t < 2.9 - 1e-9 || t > 3.2 + 1e-9) expect(track.x[i]).toBe(old[i])
      else expect((track.x[i] - old[i]) * (track.x[i] - raw.x[i])).toBeLessThanOrEqual(1e-9)
    }
  })

  it('相邻点击：过渡重叠处取较大的贴合程度', () => {
    const both = buildCursorTrack(samples, { smoothing: 0.5, clicks: [...click(3, 3.05), ...click(3.15, 3.2)] })
    const one = buildCursorTrack(samples, { smoothing: 0.5, clicks: click(3, 3.05) })
    const two = buildCursorTrack(samples, { smoothing: 0.5, clicks: click(3.15, 3.2) })
    const old = buildCursorTrack(samples, { smoothing: 0.5 })
    const raw = buildCursorTrack(samples, { smoothing: 0 })
    for (let i = Math.round(3 / old.dt); i <= Math.round(3.2 / old.dt); i++) {
      const best = Math.abs(one.x[i] - raw.x[i]) < Math.abs(two.x[i] - raw.x[i]) ? one.x[i] : two.x[i]
      expect(both.x[i]).toBeCloseTo(best, 9)
    }
  })

  it('左键拖拽途中点右键：左键的贴合区间不中断（只靠事件配对）', () => {
    const line = (t: number, type: string, button: string): string =>
      JSON.stringify({ t, type, button, x: 0, y: 0, buttons: 0 })
    const { clicks } = parseCursorJsonl(
      [line(2, 'down', 'left'), line(2.8, 'down', 'right'), line(2.9, 'up', 'right'), line(4, 'up', 'left')].join('\n')
    )
    expect(clicks.map((c) => c.button)).toEqual([0, 1, 1, 0])
    expect(maxDeviation(samples, clicks, 2, 4)).toBeLessThanOrEqual(1)
  })

  it('没有 up：贴合到末尾', () => {
    expect(maxDeviation(samples, click(4), 4, 6)).toBeLessThanOrEqual(1)
  })
})

describe('隐藏与淡出', () => {
  const idle = (samples: CursorSample[], extra: Parameters<typeof buildCursorTrack>[1] = { smoothing: 0.5 }) =>
    buildCursorTrack(samples, { hideWhenIdle: true, pointScale: 2, ...extra })
  const alphaAt = (track: ReturnType<typeof idle>, t: number): number => sampleCursor(track, t).alpha
  /** 静止到 6s，6–7s 移动，之后静止到 12s */
  const samples = record(12, (t) => [t < 6 ? 0 : Math.min(t - 6, 1) * 500, 0])

  it('开头静止 3s 后淡出；移动开始时淡入已完成；结尾静止同样淡出', () => {
    const tr = idle(samples)
    expect(alphaAt(tr, 0)).toBe(1)
    expect(alphaAt(tr, 3)).toBe(1)
    expect(alphaAt(tr, 3.15)).toBeCloseTo(0.5, 1)
    expect(alphaAt(tr, 3.31)).toBe(0)
    expect(alphaAt(tr, 5.79)).toBe(0)
    expect(alphaAt(tr, 5.9)).toBeGreaterThan(0.3)
    expect(alphaAt(tr, 6)).toBe(1)
    expect(alphaAt(tr, 9.9)).toBe(1)
    expect(alphaAt(tr, 10.4)).toBe(0)
    expect(alphaAt(tr, 12)).toBe(0)
  })

  it('点击之前提前淡入，长按不动不淡出', () => {
    const still = record(20, () => [5, 5])
    const tr = idle(still, { smoothing: 0, clicks: click(6, 11) })
    expect(alphaAt(tr, 5)).toBe(0)
    for (let t = 6; t <= 14; t += 0.01) expect(alphaAt(tr, t)).toBe(1)
    expect(alphaAt(tr, 14.4)).toBe(0)
  })

  it('2 点以内抖动不算移动（阈值按 pointScale 换成像素）', () => {
    const jitter = record(8, (t) => [100 + (Math.round(t * 120) % 2) * 3.9, 100])
    expect(alphaAt(idle(jitter), 5)).toBe(0)
    expect(alphaAt(idle(jitter, { smoothing: 0, pointScale: 1 }), 5)).toBe(1)
  })

  it('一直在动（含慢速移动、移动间歇短于 3s）不闪烁', () => {
    for (const speed of [3, 500]) {
      const tr = idle(record(20, (t) => [t * speed, 0]))
      expect(tr.alpha.every((a) => a === 1)).toBe(true)
    }
    const stopGo = idle(record(20, (t) => [Math.floor(t / 2.9) * 50, 0]))
    expect(stopGo.alpha.every((a) => a === 1)).toBe(true)
  })

  it('停顿刚过 3s：连续的浅凹，不跳变', () => {
    const tr = idle(record(8, (t) => [t < 3.2 ? 0 : (t - 3.2) * 500, 0]))
    for (let i = 1; i < tr.count; i++) expect(Math.abs(tr.alpha[i] - tr.alpha[i - 1])).toBeLessThan(0.05)
    expect(alphaAt(tr, 3.2)).toBe(1)
  })

  it('样式立即切换；应用隐藏 80ms 淡出淡入，期间保留原样式，且优先于静止淡出', () => {
    const shapes: ShapeEvent[] = [
      { t: -1, id: 2, hidden: false },
      { t: 1, id: 3, hidden: false },
      { t: 2, id: null, hidden: true },
      { t: 7, id: 4, hidden: false }
    ]
    const tr = idle(samples, { smoothing: 0.5, shapes })
    const at = (t: number) => sampleCursor(tr, t)
    expect(at(0).shape).toBe(2)
    expect(at(0.99).shape).toBe(2)
    expect(at(1.01).shape).toBe(3)
    expect(at(2)).toMatchObject({ shape: 3 })
    expect(at(2.04).alpha).toBeCloseTo(0.5, 1)
    expect(at(2.09).alpha).toBe(0)
    // 6s 起在移动，本应淡入，但应用仍隐藏
    expect(at(6.5).alpha).toBe(0)
    expect(at(7.04).alpha).toBeCloseTo(0.5, 1)
    expect(at(7.09)).toMatchObject({ shape: 4, alpha: 1 })
    // 应用恢复显示时已静止很久：仍是静止淡出
    const late = idle(samples, { smoothing: 0, shapes: [{ t: 11, id: null, hidden: false }] })
    expect(alphaAt(late, 11.5)).toBe(0)
  })

  it('首条样式晚于首个采样：之前沿用首条状态，没有过渡', () => {
    const ibeam = idle(samples, { smoothing: 0, shapes: [{ t: 0.012, id: 5, hidden: false }] })
    expect(sampleCursor(ibeam, 0)).toMatchObject({ shape: 5, alpha: 1 })
    expect(ibeam.shape.every((v) => v === 5)).toBe(true)
    const hidden = idle(samples, { smoothing: 0, shapes: [{ t: 0.012, id: null, hidden: true }] })
    expect(sampleCursor(hidden, 0).alpha).toBe(0)
    expect(hidden.alpha.every((a) => a === 0)).toBe(true)
  })

  it('录制开始时已隐藏：从头不可见', () => {
    const tr = idle(samples, { smoothing: 0, shapes: [{ t: -0.5, id: null, hidden: true }] })
    expect(tr.alpha[0]).toBe(0)
    expect(sampleCursor(tr, 0).shape).toBeNull()
  })

  it('随机跳转与顺序取样一致', () => {
    const tr = idle(samples, { smoothing: 0.5, clicks: click(8, 8.1), shapes: [{ t: 2, id: 1, hidden: false }] })
    const times = Array.from({ length: 500 }, (_, i) => i * 0.025)
    const seq = times.map((t) => sampleCursor(tr, t))
    for (let n = 0; n < times.length; n++) {
      const i = (n * 263) % times.length
      expect(sampleCursor(tr, times[i])).toEqual(seq[i])
    }
  })

  it('无新数据、关闭淡出时与旧结果一致；smoothing 0 时带点击也不改位置', () => {
    const base = buildCursorTrack(samples, { smoothing: 0.5 })
    const off = buildCursorTrack(samples, { smoothing: 0.5, clicks: [], shapes: [], hideWhenIdle: false })
    expect(off).toEqual(base)
    expect(base.alpha.every((a) => a === 1)).toBe(true)
    expect(base.shape.every((v) => v === -1)).toBe(true)
    const zig = record(3, zigzag)
    const a = buildCursorTrack(zig, { smoothing: 0 })
    const b = buildCursorTrack(zig, { smoothing: 0, clicks: click(1, 1.5) })
    expect([b.x, b.y]).toEqual([a.x, a.y])
  })
})
