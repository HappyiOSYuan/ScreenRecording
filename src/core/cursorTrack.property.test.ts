import { describe, expect, it } from 'vitest'
import { forAll, type Rand } from './__fixtures__/random'
import { buildCursorTrack, HIDE_FADE, sampleCursor } from './cursorTrack'
import type { ClickEvent, CursorSample, ShapeEvent } from './types'

function samples(r: Rand, duration: number): CursorSample[] {
  const out: CursorSample[] = []
  for (let t = 0; t < duration; t += r.real(0.01, 0.1)) out.push({ t, x: r.real(0, 2000), y: r.real(0, 1200), buttons: 0 })
  out.push({ t: duration, x: 0, y: 0, buttons: 0 })
  return out
}

/** 间隔大于过渡时长，事件之间能看到稳定状态 */
function shapes(r: Rand, duration: number): ShapeEvent[] {
  const out: ShapeEvent[] = []
  for (let t = r.real(0.01, 0.5); t < duration; t += r.real(3 * HIDE_FADE, 1)) {
    const hidden = r.bool(0.35)
    out.push({ t, id: hidden || r.bool(0.2) ? null : r.int(0, 5), hidden })
  }
  return out.length ? out : [{ t: 0.1, id: 1, hidden: false }]
}

describe('属性：光标轨迹', () => {
  it('[取样不变量] 任意取样顺序（含范围外和重复取样）结果一致', () => {
    forAll(
      60,
      (r) => {
        const duration = r.real(0.5, 4)
        const at = Array.from({ length: 50 }, () => r.real(-1, duration + 1))
        return {
          points: samples(r, duration),
          events: shapes(r, duration),
          smoothing: r(),
          hideWhenIdle: r.bool(),
          at,
          order: r.shuffle([...at, ...at.slice(0, 10)])
        }
      },
      ({ points, events, smoothing, hideWhenIdle, at, order }) => {
        const opts = { smoothing, hideWhenIdle, shapes: events }
        const track = buildCursorTrack(points, opts)
        const expected = new Map(at.map((t) => [t, sampleCursor(buildCursorTrack(points, opts), t)]))
        for (const t of order) expect(sampleCursor(track, t)).toEqual(expected.get(t))
      }
    )
  })

  it('[样式与隐藏不变量] 过渡结束后：样式是最后一次可见样式，隐藏时全透明、显示时不透明', () => {
    forAll(
      100,
      (r) => {
        const duration = r.real(1, 6)
        return { points: samples(r, duration), events: shapes(r, duration), smoothing: r() }
      },
      ({ points, events, smoothing }) => {
        const track = buildCursorTrack(points, { smoothing, shapes: events })
        const end = points[points.length - 1].t
        let visibleId: number | null = events[0].hidden ? null : events[0].id
        events.forEach((e, i) => {
          if (!e.hidden) visibleId = e.id
          const from = e.t + HIDE_FADE + 2 * track.dt
          const to = Math.min(events[i + 1]?.t ?? end, end) - 2 * track.dt
          if (to <= from) return
          const p = sampleCursor(track, (from + to) / 2)
          expect(p.shape).toBe(visibleId)
          expect(p.alpha).toBe(e.hidden ? 0 : 1)
        })
      }
    )
  })

  it('[平滑后点击位置对不上] 按住期间的任意时刻，光标就在真实位置上', () => {
    forAll(
      100,
      (r) => {
        const duration = r.real(1, 5)
        const down = r.real(0.2, duration - 0.3)
        const up = r.real(down, Math.min(duration, down + 1))
        const at = Array.from({ length: 10 }, () => r.real(down, up))
        return { points: samples(r, duration), down, up, at, smoothing: r.real(0.2, 1), button: r.int(0, 1) }
      },
      ({ points, down, up, at, smoothing, button }) => {
        const clicks: ClickEvent[] = (['down', 'up'] as const).map((type) => ({
          t: type === 'down' ? down : up,
          type,
          button,
          x: 0,
          y: 0,
          buttons: 1
        }))
        const track = buildCursorTrack(points, { smoothing, clicks })
        const raw = buildCursorTrack(points, { smoothing: 0 })
        for (const t of at) {
          const a = sampleCursor(track, t)
          const b = sampleCursor(raw, t)
          expect(a.x).toBeCloseTo(b.x, 6)
          expect(a.y).toBeCloseTo(b.y, 6)
        }
      }
    )
  })
})
