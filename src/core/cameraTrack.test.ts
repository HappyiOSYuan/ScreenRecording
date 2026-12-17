import { describe, expect, it } from 'vitest'
import { synthTelemetry } from './__fixtures__/synthetic'
import { generateAutoZooms } from './autoZoom'
import { buildCameraTrack, sampleCamera } from './cameraTrack'
import { buildCursorTrack } from './cursorTrack'
import type { ZoomRegion } from './types'

const W = 2560
const H = 1600

const zoom = (start: number, end: number, scale: number, focus: ZoomRegion['focus'] = 'follow'): ZoomRegion => ({
  id: `z-${start}`,
  start,
  end,
  scale,
  focus,
  origin: 'manual'
})

function setup(zooms: ZoomRegion[], duration = 12) {
  const tel = synthTelemetry(duration, [
    { t: 3, points: [{ x: 2300, y: 1400 }, { x: 2400, y: 1500 }] },
    { t: 7, points: [{ x: 200, y: 150 }, { x: 100, y: 100 }] }
  ])
  const cursor = buildCursorTrack(tel.samples, { smoothing: 0.5 })
  return buildCameraTrack({ zooms, cursor, frameW: W, frameH: H, duration })
}

describe('cameraTrack', () => {
  it('片段外 scale≈1、中心=画面中心', () => {
    const track = setup([zoom(4, 8, 2)])
    for (const t of [0, 1, 3, 11.9]) {
      const c = sampleCamera(track, t)
      expect(c.scale).toBeCloseTo(1, 3)
      expect(c.cx).toBeCloseTo(W / 2, 1)
      expect(c.cy).toBeCloseTo(H / 2, 1)
    }
  })

  it('片段中段 scale 接近目标（误差 < 2%）', () => {
    const track = setup([zoom(2, 6, 2)])
    const c = sampleCamera(track, 4)
    expect(Math.abs(c.scale - 2) / 2).toBeLessThan(0.02)
    const fixed = setup([zoom(2, 6, 3, { x: 0.25, y: 0.5 })])
    const d = sampleCamera(fixed, 5)
    expect(Math.abs(d.scale - 3) / 3).toBeLessThan(0.02)
    expect(d.cx).toBeCloseTo(0.25 * W, -1) // 固定点（夹紧后仍为 640 以上）
  })

  it('跟随光标：光标在角落时镜头去角落，仍夹紧不出画面', () => {
    const track = setup([zoom(2, 6, 2)])
    const c = sampleCamera(track, 3.9)
    expect(c.cx).toBeGreaterThan(W * 0.7)
    expect(c.cy).toBeGreaterThan(H * 0.7)
  })

  it('视口全程不超出画面（逐步检查，含自动生成的片段）', () => {
    const tel = synthTelemetry(12, [
      { t: 3, points: [{ x: 2500, y: 1550 }, { x: 2540, y: 1590 }] },
      { t: 7, points: [{ x: 10, y: 10 }, { x: 30, y: 20 }] }
    ])
    const cursor = buildCursorTrack(tel.samples, { smoothing: 0.5 })
    const zooms = generateAutoZooms(tel, { frameW: W, frameH: H, duration: 12 })
    expect(zooms.length).toBeGreaterThan(0)
    const track = buildCameraTrack({ zooms, cursor, frameW: W, frameH: H, duration: 12 })
    const eps = 1e-6
    for (let i = 0; i < track.count; i++) {
      const s = track.scale[i]
      expect(s).toBeGreaterThanOrEqual(1 - eps)
      const hw = W / (2 * s)
      const hh = H / (2 * s)
      if (track.cx[i] - hw < -eps || track.cx[i] + hw > W + eps || track.cy[i] - hh < -eps || track.cy[i] + hh > H + eps)
        throw new Error(`视口越界 step=${i} scale=${s} c=(${track.cx[i]},${track.cy[i]})`)
    }
  })

  it('死区：光标在视口中间 60% 内移动时，镜头中心不动', () => {
    const samples = []
    for (let i = 0; i <= 120 * 6; i++) {
      const t = i / 120
      samples.push({ t, x: 1280 + Math.sin(t * 6) * 100, y: 800 + Math.cos(t * 6) * 60, buttons: 0 })
    }
    const cursor = buildCursorTrack(samples, { smoothing: 0 })
    const track = buildCameraTrack({ zooms: [zoom(0.5, 5.5, 2)], cursor, frameW: W, frameH: H, duration: 6 })
    for (const t of [2, 3, 4, 5]) {
      const c = sampleCamera(track, t)
      expect(c.cx).toBeCloseTo(W / 2, 3)
      expect(c.cy).toBeCloseTo(H / 2, 3)
    }
  })

  it('确定性：打乱 1000 个随机时刻取样，与顺序取样逐一相等', () => {
    const track = setup([zoom(2, 6, 2), zoom(7, 10, 2.5)])
    let seed = 12345
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) >>> 0
      return seed / 2 ** 32
    }
    const ts = Array.from({ length: 1000 }, () => rnd() * 13 - 0.5)
    const sequential = [...ts].sort((a, b) => a - b).map((t) => ({ t, p: sampleCamera(track, t) }))
    const byT = new Map(sequential.map((e) => [e.t, e.p]))
    // 再按随机顺序取一遍
    for (const t of ts) expect(sampleCamera(track, t)).toEqual(byT.get(t))
    // 重新构建也完全一样
    const again = setup([zoom(2, 6, 2), zoom(7, 10, 2.5)])
    expect(Array.from(again.scale)).toEqual(Array.from(track.scale))
    expect(Array.from(again.cx)).toEqual(Array.from(track.cx))
  })

  it('t 超范围取端点', () => {
    const track = setup([zoom(2, 6, 2)])
    expect(sampleCamera(track, -5)).toEqual(sampleCamera(track, 0))
    expect(sampleCamera(track, 1e6)).toEqual(sampleCamera(track, 12))
  })

  it('打字段内没有插入点的按键借用最近的插入点；整段都没有则退回光标', () => {
    const tel = synthTelemetry(8, [{ t: 0, points: [{ x: 1280, y: 800 }] }])
    const cursor = buildCursorTrack(tel.samples, { smoothing: 0.5 })
    const z = [zoom(0, 8, 2)]
    const caret = { x: 2300, y: 700, w: 0, h: 40 }
    // 只有最后一个按键带插入点：前面没有插入点的按键也应让镜头去右侧
    const keys = [2, 2.2, 2.4, 2.6, 2.8].map((t, i) => (i === 4 ? { t, caret } : { t }))
    const withCaret = buildCameraTrack({ zooms: z, cursor, frameW: W, frameH: H, duration: 8, keys })
    expect(sampleCamera(withCaret, 2.5).cx).toBeGreaterThan(1280)
    expect(sampleCamera(withCaret, 3.5).cx).toBeGreaterThan(1500)
    // 整段都没有插入点：与不传按键完全一致（退回光标）
    const noCaret = buildCameraTrack({ zooms: z, cursor, frameW: W, frameH: H, duration: 8, keys: keys.map((k) => ({ t: k.t })) })
    const noKeys = buildCameraTrack({ zooms: z, cursor, frameW: W, frameH: H, duration: 8 })
    expect(Array.from(noCaret.cx)).toEqual(Array.from(noKeys.cx))
  })
})
