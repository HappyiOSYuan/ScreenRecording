import { describe, expect, it } from 'vitest'
import { forAll, type Rand } from './__fixtures__/random'
import { synthRestless, synthTelemetry } from './__fixtures__/synthetic'
import { DEFAULT_AUTO_ZOOM as cfg, generateAutoZooms } from './autoZoom'
import type { KeyEvent, Telemetry, ZoomRegion } from './types'

const W = 2560
const H = 1600
const gen = (tel: Telemetry, duration: number): ZoomRegion[] =>
  generateAutoZooms(tel, { frameW: W, frameH: H, duration })

/** [a, b] 是否被若干首尾相接的片段整个盖住 */
function covered(zooms: ZoomRegion[], a: number, b: number): boolean {
  let at = a
  for (const z of zooms) if (z.start <= at + 1e-9 && z.end > at) at = z.end
  return at >= b - 1e-9
}

/** 一直在动的光标（不产生停留候选），点击和按键另给 */
function restless(duration: number, clicks: Array<{ t: number; x: number; y: number }>, keys: KeyEvent[] = []): Telemetry {
  const tel = synthRestless(duration, 30)
  tel.clicks = clicks.map((c) => ({ ...c, type: 'down' as const, button: 0, buttons: 1 }))
  tel.keys = keys
  return tel
}

function typing(r: Rand, from: number, to: number): KeyEvent[] {
  const keys: KeyEvent[] = []
  const caret = r.bool()
  const x = r.real(100, W - 100)
  const y = r.real(100, H - 100)
  for (let t = from; t < to; t += r.real(0.05, 1.4))
    keys.push(caret ? { t, caret: { x: x + (t - from) * 20, y, w: 2, h: 30 } } : { t })
  return keys
}

describe('属性：自动缩放', () => {
  it('[打字时被当成发呆不放大] 任意长的打字段，从第一键到最后一键都在放大片段里', () => {
    forAll(
      200,
      (r) => {
        const click = { t: r.real(0.6, 3), x: r.real(100, W - 100), y: r.real(100, H - 100) }
        const from = click.t + r.real(0.2, 8)
        const keys = typing(r, from, from + r.real(3, 25))
        const duration = keys[keys.length - 1].t + r.real(0, 8)
        const still = r.bool()
        return { click, keys, duration, still }
      },
      ({ click, keys, duration, still }) => {
        const tel = still ? synthTelemetry(duration, [{ t: click.t, points: [click] }], 30) : restless(duration, [click])
        tel.keys = keys
        const zooms = gen(tel, duration)
        expect(covered(zooms, keys[0].t, keys[keys.length - 1].t)).toBe(true)
      }
    )
  })

  it('[只按时间合并，远处的点击被并成一个大框] 时间挨着、相距很远的点击各自 2 倍、互不合并', () => {
    forAll(
      200,
      (r) => {
        const corners = [
          { x: 200, y: 200 },
          { x: W - 200, y: 200 },
          { x: W - 200, y: H - 200 },
          { x: 200, y: H - 200 }
        ]
        let t = r.real(1, 2)
        const first = r.int(0, 3)
        const clicks = Array.from({ length: r.int(2, 6) }, (_, i) => {
          // 间隔 1.5–2.2s：片段不重叠，但空档小于 mergeGap
          if (i > 0) t += r.real(1.51, 2.2)
          return { t, ...corners[(first + i) % 4] }
        })
        return { clicks, duration: t + r.real(2, 6) }
      },
      ({ clicks, duration }) => {
        const zooms = gen(restless(duration, clicks), duration)
        expect(zooms).toHaveLength(clicks.length)
        for (const z of zooms) expect(z.scale).toBeCloseTo(cfg.defaultScale, 9)
      }
    )
  })

  it('[点「停止」也触发放大] 最后 0.8 秒内的点击不改变结果', () => {
    forAll(
      200,
      (r) => {
        const duration = r.real(4, 30)
        const point = (): { x: number; y: number } => ({ x: r.real(0, W), y: r.real(0, H) })
        const clicks = Array.from({ length: r.int(0, 6) }, () => ({ t: r.real(0, duration - 1), ...point() })).sort((a, b) => a.t - b.t)
        const late = Array.from({ length: r.int(1, 3) }, () => ({ t: r.real(duration - cfg.ignoreEnd + 0.001, duration), ...point() })).sort(
          (a, b) => a.t - b.t
        )
        return { duration, clicks, late }
      },
      ({ duration, clicks, late }) => {
        expect(gen(restless(duration, [...clicks, ...late]), duration)).toEqual(gen(restless(duration, clicks), duration))
      }
    )
  })

  it('[点击分散时倍数掉到 1.25，看起来没放大] 有点击的片段倍数都不低于 1.6', () => {
    forAll(
      200,
      (r) => {
        const duration = r.real(3, 30)
        const clicks = Array.from({ length: r.int(1, 12) }, () => ({
          t: r.real(0.5, duration - 0.8),
          x: r.real(0, W),
          y: r.real(0, H)
        })).sort((a, b) => a.t - b.t)
        return { duration, clicks }
      },
      ({ duration, clicks }) => {
        const zooms = gen(restless(duration, clicks), duration)
        expect(zooms.length).toBeGreaterThan(0)
        for (const z of zooms) {
          expect(z.scale).toBeGreaterThanOrEqual(cfg.minScaleStrong - 1e-9)
          expect(z.scale).toBeLessThanOrEqual(cfg.defaultScale + 1e-9)
        }
        for (const c of clicks) expect(covered(zooms, c.t, c.t)).toBe(true)
      }
    )
  })

  it('[片段重叠] 含打字、极短录制、结尾扎堆的任意输入：不重叠、按序、在录制范围内、够最短时长', () => {
    forAll(
      600,
      (r) => {
        const kind = r.pick(['normal', 'tiny', 'tail'] as const)
        const duration = kind === 'tiny' ? r.real(0.05, 3) : r.real(3, 40)
        const at = (): number => (kind === 'tail' ? r.real(Math.max(0, duration - 3), duration) : r.real(0, duration))
        const groups = Array.from({ length: r.int(0, kind === 'tail' ? 6 : 12) }, () => ({
          t: at(),
          gap: r.real(0.05, 1.3),
          points: Array.from({ length: r.int(1, 4) }, () => ({ x: r.real(0, W), y: r.real(0, H) }))
        }))
        const keys = Array.from({ length: r.int(0, 3) }, () => at())
          .flatMap((from) => typing(r, from, Math.min(duration, from + r.real(0, 4))))
          .sort((a, b) => a.t - b.t)
        return { duration, groups, keys }
      },
      ({ duration, groups, keys }) => {
        const tel = synthTelemetry(duration, groups, 30)
        tel.keys = keys
        const zooms = gen(tel, duration)
        zooms.forEach((z, i) => {
          expect(z.start).toBeGreaterThanOrEqual(0)
          expect(z.end).toBeLessThanOrEqual(duration + 1e-9)
          expect(z.end).toBeGreaterThan(z.start)
          if (duration >= cfg.minDuration) expect(z.end - z.start).toBeGreaterThanOrEqual(cfg.minDuration - 1e-9)
          if (i > 0) expect(zooms[i - 1].end).toBeLessThanOrEqual(z.start + 1e-9)
        })
      }
    )
  })
})
