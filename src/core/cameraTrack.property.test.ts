import { describe, expect, it } from 'vitest'
import { buildCameraTrack, CAMERA_DT, type CameraInput, type CameraOptions, type CameraTrack } from './cameraTrack'
import { buildCursorTrack, sampleCursor } from './cursorTrack'
import { criticallyDamped, type SpringState, stepSpring } from './spring'
import { resolveSegmentCarets, typingSegments } from './telemetry'
import type { KeyEvent, ZoomRegion } from './types'

const W = 2560
const H = 1600

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)
const clampCenter = (c: number, frame: number, s: number): number => clamp(c, frame / (2 * s), frame - frame / (2 * s))

/** 参考实现：每一步都从段首扫描按键（改为下标推进之前的写法），只用于对照。 */
function referenceTrack(input: CameraInput, opts: CameraOptions = {}): Pick<CameraTrack, 'count' | 'scale' | 'cx' | 'cy'> {
  const dt = opts.dt ?? CAMERA_DT
  const scaleSpring = opts.scaleSpring ?? criticallyDamped(120)
  const panSpring = opts.panSpring ?? criticallyDamped(80)
  const dead = opts.deadZone ?? 0.6
  const { frameW, frameH, duration, cursor } = input
  const zooms = [...input.zooms].sort((a, b) => a.start - b.start)
  const count = Math.max(1, Math.floor(duration / dt + 1e-9) + 1)
  const scale = new Float64Array(count)
  const cx = new Float64Array(count)
  const cy = new Float64Array(count)
  const sS: SpringState = { x: 1, v: 0 }
  const sX: SpringState = { x: frameW / 2, v: 0 }
  const sY: SpringState = { x: frameH / 2, v: 0 }
  let tcx = frameW / 2
  let tcy = frameH / 2
  let zi = 0
  const typing = typingSegments(input.keys ?? []).map((seg) => ({ ...seg, carets: resolveSegmentCarets(seg.keys) }))
  let ti = 0

  for (let i = 0; i < count; i++) {
    const t = i * dt
    while (zi < zooms.length && zooms[zi].end <= t) zi++
    let active: ZoomRegion | null = null
    for (let k = zi; k < zooms.length && zooms[k].start <= t; k++) {
      if (zooms[k].end > t) active = zooms[k]
    }
    let targetScale = 1
    if (active) {
      targetScale = Math.max(1, active.scale)
      if (active.focus === 'follow') {
        while (ti < typing.length && typing[ti].tEnd < t) ti++
        let target: { x: number; y: number } | null = null
        if (ti < typing.length && typing[ti].tStart <= t) {
          const ks = typing[ti].keys
          const eff = typing[ti].carets
          let c: KeyEvent['caret'] | undefined
          for (let n = 0; n < ks.length; n++) {
            if (ks[n].t > t && c) break
            c = eff[n]
          }
          if (c) target = { x: c.x, y: c.y + c.h / 2 }
        }
        if (target || cursor.count > 0) {
          const p = target ?? sampleCursor(cursor, t)
          const halfDeadW = (frameW / targetScale) * dead * 0.5
          const halfDeadH = (frameH / targetScale) * dead * 0.5
          const dx = p.x - tcx
          const dy = p.y - tcy
          if (dx > halfDeadW) tcx += dx - halfDeadW
          else if (dx < -halfDeadW) tcx += dx + halfDeadW
          if (dy > halfDeadH) tcy += dy - halfDeadH
          else if (dy < -halfDeadH) tcy += dy + halfDeadH
        }
      } else {
        tcx = active.focus.x * frameW
        tcy = active.focus.y * frameH
      }
      tcx = clampCenter(tcx, frameW, targetScale)
      tcy = clampCenter(tcy, frameH, targetScale)
    } else {
      tcx = frameW / 2
      tcy = frameH / 2
    }
    stepSpring(sS, targetScale, scaleSpring, dt)
    stepSpring(sX, tcx, panSpring, dt)
    stepSpring(sY, tcy, panSpring, dt)
    if (sS.x < 1) {
      sS.x = 1
      sS.v = Math.max(0, sS.v)
    }
    sX.x = clampCenter(sX.x, frameW, sS.x)
    sY.x = clampCenter(sY.x, frameH, sS.x)
    scale[i] = sS.x
    cx[i] = sX.x
    cy[i] = sY.x
  }
  return { count, scale, cx, cy }
}

function rng(seed: number): () => number {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let x = Math.imul(s ^ (s >>> 15), s | 1)
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61)
    return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32
  }
}

interface Case {
  duration: number
  keys: KeyEvent[]
  zooms: ZoomRegion[]
  cursorSeed: number
  opts: CameraOptions
}

function genCase(seed: number): Case {
  const r = rng(seed)
  const duration = 4 + r() * 8
  // 部分时刻正好落在模拟步上，覆盖「按键时刻 == t」
  const snap = (t: number): number => (r() < 0.4 ? Math.round(t / CAMERA_DT) * CAMERA_DT : t)
  const caret = (): KeyEvent['caret'] => ({ x: r() * W, y: r() * H, w: 2, h: r() * 60 })

  const keys: KeyEvent[] = []
  let t = r() * 2 - 0.5
  while (t < duration) {
    const caretRate = [0, 0.15, 0.7, 1][Math.floor(r() * 4)]
    const n = 1 + Math.floor(r() * 25)
    for (let i = 0; i < n; i++) {
      keys.push(r() < caretRate ? { t, caret: caret() } : { t })
      if (r() >= 0.2) t = snap(t + r() * 0.4) // 否则下一个按键同一时刻
    }
    t = snap(t + 1.5 + r() * 2)
  }
  keys.sort((a, b) => a.t - b.t)
  // 少数用例打乱顺序：新旧写法在乱序输入下也应一致
  if (seed % 10 === 0) {
    for (let i = keys.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1))
      if (r() < 0.3) [keys[i], keys[j]] = [keys[j], keys[i]]
    }
  }

  // 起点各自随机，自然产生间隔与重叠
  const zooms: ZoomRegion[] = Array.from({ length: 1 + Math.floor(r() * 6) }, (_, i) => {
    const start = snap(r() * duration)
    return {
      id: `z${i}`,
      start,
      end: snap(start + 0.2 + r() * (duration / 2)),
      scale: 0.8 + r() * 3,
      focus: r() < 0.25 ? { x: r(), y: r() } : ('follow' as const),
      origin: 'manual' as const
    }
  })
  // 死区为 0 时目标直接等于插入点，取错一个按键就能看出来
  const opts: CameraOptions = r() < 0.7 ? { deadZone: 0 } : {}
  return { duration, keys, zooms, cursorSeed: Math.floor(r() * 2 ** 31), opts }
}

function toInput(c: Case): CameraInput {
  const r = rng(c.cursorSeed)
  // 少数用例没有光标数据
  const n = r() < 0.15 ? 0 : Math.ceil(c.duration * 10)
  const samples = Array.from({ length: n }, (_, i) => ({ t: i / 10, x: r() * W, y: r() * H, buttons: 0 }))
  const cursor = buildCursorTrack(samples, { smoothing: 0.5 })
  return { zooms: c.zooms, cursor, frameW: W, frameH: H, duration: c.duration, keys: c.keys }
}

/** 返回第一处不逐位相等的描述；全部相等返回 null。 */
function firstDiff(input: CameraInput, opts: CameraOptions): string | null {
  const got = buildCameraTrack(input, opts)
  const want = referenceTrack(input, opts)
  if (got.count !== want.count) return `count ${got.count} != ${want.count}`
  for (const name of ['scale', 'cx', 'cy'] as const) {
    for (let i = 0; i < want.count; i++) {
      if (!Object.is(got[name][i], want[name][i])) return `${name}[${i}] ${got[name][i]} != ${want[name][i]}`
    }
  }
  return null
}

describe('cameraTrack 属性测试', () => {
  it('随机按键与片段：与逐步从段首扫描的参考实现逐位相等', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const c = genCase(seed)
      const diff = firstDiff(toInput(c), c.opts)
      if (diff) throw new Error(`seed=${seed} ${diff}\n输入=${JSON.stringify(c)}`)
    }
  })

  it('按键数与时长翻倍时，按键访问次数只线性增长', () => {
    let reads = 0
    const run = (seconds: number, build: typeof referenceTrack): number => {
      // 每秒 6 键连续打字，整段一个 follow 片段
      const keys: KeyEvent[] = Array.from({ length: seconds * 6 }, (_, i) => ({
        get t() {
          reads++
          return i / 6
        },
        caret: { x: (i * 37) % W, y: (i * 53) % H, w: 2, h: 40 }
      }))
      const zooms: ZoomRegion[] = [{ id: 'z', start: 0, end: seconds, scale: 2, focus: 'follow', origin: 'manual' }]
      const cursor = buildCursorTrack([], { smoothing: 0.5 })
      reads = 0
      build({ zooms, cursor, frameW: W, frameH: H, duration: seconds, keys })
      return reads
    }
    const a = run(10, buildCameraTrack)
    const b = run(20, buildCameraTrack)
    const info = `10 秒=${a} 次，20 秒=${b} 次`
    expect(b / a, info).toBeLessThan(2.2)
    // 上界：每步一次 + 每键常数次
    expect(b, info).toBeLessThan(20 / CAMERA_DT + 1 + 120 * 10)
    // 对照：这个计数方式能看出旧写法的平方级
    expect(run(20, referenceTrack) / run(10, referenceTrack)).toBeGreaterThan(3.5)
  })
})
