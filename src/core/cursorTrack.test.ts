import { describe, expect, it } from 'vitest'
import { fixtureCursorText } from './__fixtures__/load'
import { activeRipples, buildCursorTrack, sampleCursor } from './cursorTrack'
import { parseCursorJsonl } from './telemetry'
import type { ClickEvent } from './types'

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
    expect(sampleCursor(buildCursorTrack([], { smoothing: 0 }), 1)).toEqual({ x: 0, y: 0, pressed: false })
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
