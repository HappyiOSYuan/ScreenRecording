import { describe, expect, it } from 'vitest'
import { synthRestless, synthTelemetry } from './__fixtures__/synthetic'
import { DEFAULT_AUTO_ZOOM, generateAutoZooms, mergeWithManual } from './autoZoom'
import { fixtureCursorText, fixtureMeta, real1142, real1341 } from './__fixtures__/load'
import { parseCursorJsonl } from './telemetry'
import { buildCameraTrack, sampleCamera } from './cameraTrack'
import { buildCursorTrack } from './cursorTrack'
import type { KeyEvent, ZoomRegion } from './types'

const frame = { frameW: 2560, frameH: 1600, duration: 30 }
const cfg = DEFAULT_AUTO_ZOOM

describe('generateAutoZooms', () => {
  it('3 组点击（组内 0.5s、组间 5s）→ 恰好 3 个片段，边界符合配置', () => {
    const groups = [
      { t: 2, points: [{ x: 600, y: 400 }, { x: 640, y: 440 }, { x: 600, y: 480 }] },
      { t: 8, points: [{ x: 1800, y: 900 }, { x: 1840, y: 940 }, { x: 1800, y: 980 }] },
      { t: 14, points: [{ x: 900, y: 1200 }, { x: 940, y: 1240 }, { x: 900, y: 1280 }] }
    ]
    const tel = synthTelemetry(30, groups)
    const zooms = generateAutoZooms(tel, frame)
    expect(zooms).toHaveLength(3)
    groups.forEach((g, i) => {
      const first = g.t
      const last = g.t + 1
      expect(zooms[i].start).toBeCloseTo(first - cfg.leadIn, 1)
      expect(zooms[i].end).toBeGreaterThanOrEqual(last + cfg.leadOut - 0.01)
      expect(zooms[i].end - zooms[i].start).toBeGreaterThanOrEqual(cfg.minDuration - 1e-9)
      expect(zooms[i].origin).toBe('auto')
      expect(zooms[i].focus).toBe('follow')
      expect(zooms[i].scale).toBeCloseTo(cfg.defaultScale, 5)
    })
    expect(zooms.map((z) => z.id)).toEqual(['auto-1', 'auto-2', 'auto-3'])
    // 确定性
    expect(generateAutoZooms(tel, frame)).toEqual(zooms)
  })

  describe('停留检测', () => {
    const still = (duration: number, hz = 120) => {
      const samples = []
      for (let i = 0; i <= duration * hz; i++) samples.push({ t: i / hz, x: 800, y: 600, buttons: 0 })
      return samples
    }

    it('鼠标静止 30 秒、无点击 → 0 个片段', () => {
      const tel = { samples: still(30), clicks: [], windowFrames: [], keys: [], cursorImages: [], shapes: [], scrolls: [] }
      expect(generateAutoZooms(tel, frame)).toHaveLength(0)
    })

    it('静止 1.2 秒（0.5–2.5s 内）仍被识别为停留 → 1 个片段', () => {
      const samples = []
      for (let i = 0; i <= 120 * 10; i++) {
        const t = i / 120
        let x = 100 + t * 200
        if (t >= 3 && t <= 4.2) x = 100 + 3 * 200
        else if (t > 4.2) x = 100 + (t - 1.2) * 200
        samples.push({ t, x, y: 500, buttons: 0 })
      }
      const zooms = generateAutoZooms({ samples, clicks: [], windowFrames: [], keys: [], cursorImages: [], shapes: [], scrolls: [] }, { ...frame, duration: 10 })
      expect(zooms).toHaveLength(1)
      expect(zooms[0].start).toBeLessThan(3)
      expect(zooms[0].end).toBeGreaterThan(4.2)
    })

    it('静止 30 秒中间夹一次点击 → 只有 1 个短片段（< 5 秒）', () => {
      const tel = {
        samples: still(30),
        clicks: [
          { t: 15, type: 'down' as const, button: 0, x: 800, y: 600, buttons: 1 },
          { t: 15.08, type: 'up' as const, button: 0, x: 800, y: 600, buttons: 0 }
        ],
        windowFrames: [], keys: [], cursorImages: [], shapes: [], scrolls: []
      }
      const zooms = generateAutoZooms(tel, frame)
      expect(zooms).toHaveLength(1)
      expect(zooms[0].end - zooms[0].start).toBeLessThan(5)
    })
  })

  it('只有短停留（无点击、不停留）→ 0 个片段', () => {
    expect(generateAutoZooms(synthRestless(20), frame)).toHaveLength(0)
  })

  it('只有 0.6s 的短停留（弱候选总时长 < 0.8s）→ 0 个片段', () => {
    const samples = []
    for (let i = 0; i <= 120 * 6; i++) {
      const t = i / 120
      // 3s 前持续移动；3.0–3.6s 停；之后继续移动
      let x = 100 + t * 200
      if (t > 3.0) x = Math.max(100 + 3.0 * 200, 100 + (t - 0.6) * 200)
      if (t > 3.0 && t < 3.6) x = 700
      samples.push({ t, x, y: 500, buttons: 0 })
    }
    expect(generateAutoZooms({ samples, clicks: [], windowFrames: [], keys: [], cursorImages: [], shapes: [], scrolls: [] }, frame)).toHaveLength(0)
  })

  it('开头 0.5s 内的点击不放大', () => {
    const tel = synthRestless(10)
    tel.clicks.push({ t: 0.3, type: 'down', button: 0, x: 500, y: 500, buttons: 1 })
    expect(generateAutoZooms(tel, { ...frame, duration: 10 })).toHaveLength(0)
  })

  it('点分布很广的一组 → 倍数降低，且外接框（含边距）在放大后的视口内', () => {
    const pts = [0, 1, 2, 3].map((i) => ({ x: 400 + i * 350, y: 500 + (i % 2) * 100 }))
    const tel = synthTelemetry(30, [{ t: 3, points: pts }])
    const zooms = generateAutoZooms(tel, frame)
    expect(zooms).toHaveLength(1)
    const z = zooms[0]
    expect(z.scale).toBeLessThan(cfg.defaultScale)
    expect(z.scale).toBeGreaterThanOrEqual(cfg.minScale)
    const xs = pts.map((p) => p.x)
    const ys = pts.map((p) => p.y)
    const bw = (Math.max(...xs) - Math.min(...xs)) * (1 + 2 * cfg.fitMargin)
    const bh = (Math.max(...ys) - Math.min(...ys)) * (1 + 2 * cfg.fitMargin)
    expect(frame.frameW / z.scale).toBeGreaterThanOrEqual(bw - 1e-6)
    expect(frame.frameH / z.scale).toBeGreaterThanOrEqual(bh - 1e-6)
  })

  it('片段不超出 [0, duration]，间隔 < 0.8s 且距离近的合并，距离远的不合并', () => {
    const tel = synthTelemetry(10, [
      { t: 0.8, points: [{ x: 500, y: 500 }] },
      { t: 3.0, points: [{ x: 600, y: 560 }] }, // 与上一个间隔 2.2s > 1.5s（不同组），片段间隔 0.7s < 0.8s 且很近 → 合并
      { t: 5.0, points: [{ x: 2400, y: 300 }] } // 离得远 → 不合并
    ])
    const zooms = generateAutoZooms(tel, { ...frame, duration: 10 })
    for (const z of zooms) {
      expect(z.start).toBeGreaterThanOrEqual(0)
      expect(z.end).toBeLessThanOrEqual(10)
    }
    expect(zooms).toHaveLength(2)
    expect(zooms[0].end).toBeLessThan(zooms[1].start + 1e-9 + 5)
  })

  it('时间相邻但距离远的两组各自独立，都是 2.0×', () => {
    const tel = synthTelemetry(20, [
      { t: 3, points: [{ x: 200, y: 400 }] },
      { t: 4.2, points: [{ x: 2300, y: 1200 }] }
    ])
    const zooms = generateAutoZooms(tel, { ...frame, duration: 20 })
    expect(zooms).toHaveLength(2)
    for (const z of zooms) expect(z.scale).toBeCloseTo(2, 5)
  })

  it('录制最后 0.8s 内的点击不算候选', () => {
    const tel = synthTelemetry(10, [{ t: 9.5, points: [{ x: 800, y: 600 }] }])
    expect(generateAutoZooms(tel, { ...frame, duration: 10 })).toHaveLength(0)
  })

  it('含点击的组倍数下限 1.6（点分布很广也不低于）', () => {
    const pts = [0, 1, 2, 3].map((i) => ({ x: 100 + i * 800, y: 300 + (i % 2) * 900 }))
    const tel = synthTelemetry(30, [{ t: 3, points: pts, gap: 0.5 }])
    const zooms = generateAutoZooms(tel, frame)
    expect(zooms.length).toBeGreaterThan(0)
    for (const z of zooms) expect(z.scale).toBeGreaterThanOrEqual(cfg.minScaleStrong - 1e-9)
  })
})

describe('打字', () => {
  const caretKeys = (t0: number, n: number, x0: number, dx: number, gap = 0.2): KeyEvent[] =>
    Array.from({ length: n }, (_, i) => ({ t: t0 + i * gap, caret: { x: x0 + i * dx, y: 600, w: 0, h: 40 } }))

  it('点击输入框后连续打字 3 秒：片段持续到最后一次按键之后，镜头中心随插入点右移', () => {
    const tel = synthTelemetry(20, [{ t: 3, points: [{ x: 800, y: 600 }] }])
    tel.keys = caretKeys(3.5, 16, 600, 60) // 3.5–6.5s，插入点 600 → 1500
    const zooms = generateAutoZooms(tel, { ...frame, duration: 20 })
    expect(zooms).toHaveLength(1)
    expect(zooms[0].end).toBeGreaterThanOrEqual(6.5 + cfg.leadOut - 1e-6)
    expect(zooms[0].scale).toBeGreaterThanOrEqual(cfg.minScaleStrong)

    // 固定 3× 看镜头平移
    const z3: ZoomRegion[] = [{ ...zooms[0], scale: 3 }]
    const cursor = buildCursorTrack(tel.samples, { smoothing: 0.5 })
    const cam = buildCameraTrack({ zooms: z3, cursor, keys: tel.keys, ...frame, duration: 20 })
    const early = sampleCamera(cam, 3.6)
    const late = sampleCamera(cam, 6.5)
    expect(late.cx).toBeGreaterThan(early.cx + 100)
    // 打到右边时插入点仍在视口内
    expect(Math.abs(1500 - late.cx)).toBeLessThan(frame.frameW / late.scale / 2)

    // 不带 keys 时镜头不会跟过去，插入点已跑出视口
    const camNoKeys = buildCameraTrack({ zooms: z3, cursor, ...frame, duration: 20 })
    const noKeys = sampleCamera(camNoKeys, 6.5)
    expect(noKeys.cx).toBeLessThan(late.cx - 100)
    expect(Math.abs(1500 - noKeys.cx)).toBeGreaterThan(frame.frameW / noKeys.scale / 2)
  })

  it('没有插入点：位置取段前最后一次点击', () => {
    const tel = synthTelemetry(20, [{ t: 3, points: [{ x: 700, y: 500 }] }])
    tel.keys = [4, 4.3, 4.6, 6.2].map((t) => ({ t }))
    const zooms = generateAutoZooms(tel, { ...frame, duration: 20 })
    expect(zooms).toHaveLength(1) // 打字段（位置取点击处）与点击同组；6.2 的按键间隔 ≥ 1.5s 另成一段，但位置相同、时间相邻 → 合并
    expect(zooms[0].end).toBeGreaterThanOrEqual(6.2 + cfg.leadOut - 1e-6)
  })
})

describe('真实 fixture', () => {
  it('4 个停留点（各约 1.3s、衔接紧、相距远）→ 各自独立的片段，倍数在 [minScale, defaultScale]', () => {
    const tel = parseCursorJsonl(fixtureCursorText())
    const meta = fixtureMeta()
    const zooms = generateAutoZooms(tel, { frameW: meta.sizePixels.w, frameH: meta.sizePixels.h, duration: 8.3 })
    expect(zooms.length).toBeGreaterThanOrEqual(1)
    expect(zooms[0].scale).toBeLessThanOrEqual(DEFAULT_AUTO_ZOOM.defaultScale)
    expect(zooms[0].scale).toBeGreaterThanOrEqual(DEFAULT_AUTO_ZOOM.minScale)
    for (const z of zooms) {
      expect(z.start).toBeGreaterThanOrEqual(0)
      expect(z.end).toBeLessThanOrEqual(8.3)
    }
  })
})

describe('真实录制 real-1142', () => {
  const { cursorText, meta } = real1142()
  const tel = parseCursorJsonl(cursorText)
  const zooms = generateAutoZooms(tel, {
    frameW: meta.sizePixels.w,
    frameH: meta.sizePixels.h,
    duration: meta.durationSec ?? 14.3
  })

  it('9.25s 与 9.88s 的点击所在片段倍数 ≥ 1.6，且不含 14.24s', () => {
    const z = zooms.filter((r) => r.start <= 9.88 && r.end >= 9.25)
    expect(z.length).toBeGreaterThan(0)
    for (const r of z) {
      expect(r.scale).toBeGreaterThanOrEqual(1.6 - 1e-9)
      expect(r.end).toBeLessThan(14.24)
    }
  })

  it('14.24s 的点击（点停止）不产生片段', () => {
    expect(zooms.some((r) => r.start <= 14.24 && r.end >= 14.24)).toBe(false)
  })
})

describe('真实录制 real-1341（片段重叠回归）', () => {
  const { cursorText, meta } = real1341()
  const tel = parseCursorJsonl(cursorText)
  const zooms = generateAutoZooms(tel, {
    frameW: meta.sizePixels.w,
    frameH: meta.sizePixels.h,
    duration: meta.durationSec ?? 12.7
  })

  it('片段互不重叠', () => {
    for (let i = 1; i < zooms.length; i++) expect(zooms[i - 1].end).toBeLessThanOrEqual(zooms[i].start + 1e-9)
  })

  it('打字 4.1–8.2s 与点击 9.1–10.8s 都在放大片段之内', () => {
    const covered = (a: number, b: number): boolean => zooms.some((z) => z.start <= a + 1e-9 && z.end >= b - 1e-9)
    expect(covered(4.1, 8.2)).toBe(true)
    expect(covered(9.1, 10.8)).toBe(true)
  })
})

describe('性质测试：随机遥测', () => {
  it('200 组随机输入：不重叠、按序、时长 ≥ minDuration', () => {
    let seed = 12345
    const rnd = (): number => {
      seed = (seed * 1664525 + 1013904223) % 4294967296
      return seed / 4294967296
    }
    for (let n = 0; n < 200; n++) {
      const duration = 4 + rnd() * 40
      const groups: Array<{ t: number; gap: number; points: Array<{ x: number; y: number }> }> = []
      let t = 0.3 + rnd() * 2
      while (t < duration - 1 && groups.length < 12) {
        const gap = 0.1 + rnd() * 1.2
        const points = Array.from({ length: 1 + Math.floor(rnd() * 4) }, () => ({ x: rnd() * 2560, y: rnd() * 1600 }))
        groups.push({ t, gap, points })
        t += (points.length - 1) * gap + 0.2 + rnd() * 4
      }
      const tel = synthTelemetry(duration, groups)
      const keys: KeyEvent[] = []
      if (rnd() < 0.5) {
        const t0 = rnd() * duration
        for (let k = 0; k < 6; k++) keys.push({ t: t0 + k * 0.15 })
      }
      tel.keys = keys
      const zooms = generateAutoZooms(tel, { frameW: 2560, frameH: 1600, duration })
      for (let i = 0; i < zooms.length; i++) {
        expect(zooms[i].end - zooms[i].start).toBeGreaterThanOrEqual(cfg.minDuration - 1e-9)
        if (i > 0) expect(zooms[i - 1].end).toBeLessThanOrEqual(zooms[i].start + 1e-9)
      }
    }
  })
})

describe('mergeWithManual', () => {
  const z = (id: string, start: number, end: number, origin: 'auto' | 'manual'): ZoomRegion => ({
    id,
    start,
    end,
    scale: 2,
    focus: 'follow',
    origin
  })
  it('保留所有 manual，丢弃与 manual 重叠的 auto，按 start 排序', () => {
    const existing = [z('m1', 5, 8, 'manual'), z('old-auto', 20, 22, 'auto')]
    const generated = [
      z('auto-1', 1, 3, 'auto'),
      z('auto-2', 7, 9, 'auto'), // 与 m1 重叠
      z('auto-3', 8, 10, 'auto'), // 只在边界相接，不算重叠
      z('auto-4', 12, 14, 'auto')
    ]
    const r = mergeWithManual(existing, generated)
    expect(r.map((x) => x.id)).toEqual(['auto-1', 'm1', 'auto-3', 'auto-4'])
  })
})
