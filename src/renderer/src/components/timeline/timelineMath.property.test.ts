// 时间轴夹取函数的性质测试：固定种子，失败信息带种子和输入。
import { describe, expect, it } from 'vitest'
import {
  clampMove,
  clampResizeEnd,
  clampResizeStart,
  clampTrimEnd,
  clampTrimStart,
  type Bounds,
  type Span
} from './timelineMath'

const RUNS = 10000
const EPS = 1e-9

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 时间值：任意浮点、整毫秒、半毫秒附近混合 */
function time(r: () => number, max: number): number {
  const v = r() * max
  const k = r()
  if (k < 0.5) return v
  if (k < 0.75) return Math.round(v * 1000) / 1000
  return (Math.floor(v * 1000) + 0.5 + (r() - 0.5) * 1e-3) / 1000
}

interface Case {
  b: Bounds
  z: Span
  minLen: number
  /** 拖到的目标时刻，常常远超边界 */
  to: number
  delta: number
  duration: number
  grid: boolean
}

function gen(r: () => number): Case {
  const lo = r() < 0.2 ? 0 : time(r, 20)
  const hi = lo + time(r, r() < 0.3 ? 1.5 : 12)
  const a = r() < 0.2 ? lo : lo + r() * (hi - lo)
  // 一成的片段比整个范围还长，覆盖「放不下」
  const c = r() < 0.1 ? a + (hi - lo) + time(r, 3) : r() < 0.2 ? hi : a + r() * (hi - a)
  return {
    b: { lo, hi },
    z: { start: a, end: c },
    minLen: r() < 0.5 ? 1 : 0.5,
    to: time(r, 50) - 10,
    delta: time(r, 40) - 20,
    duration: hi,
    grid: r() < 0.5
  }
}

/** check 返回 null 表示通过，否则是原因 */
function property(check: (c: Case) => string | null): void {
  for (let seed = 1; seed <= RUNS; seed++) {
    const c = gen(rng(seed))
    const why = check(c)
    if (why) expect.fail(`seed=${seed} ${why} 输入=${JSON.stringify(c)}`)
  }
}

const bad = (out: Span, why: string): string => `${why} 输出=${JSON.stringify(out)}`

describe('性质：片段拖动', () => {
  it('clampMove：不越界、长度不变；放不下时原样返回', () => {
    property(({ z, b, delta, grid }) => {
      const out = clampMove(z, delta, b, grid)
      const len = z.end - z.start
      if (b.hi - b.lo < len) return out.start === z.start && out.end === z.end ? null : bad(out, '应原样返回')
      if (out.start < b.lo || out.end > b.hi) return bad(out, '越界')
      return Math.abs(out.end - out.start - len) <= EPS ? null : bad(out, '长度变了')
    })
  })

  it('clampResizeStart：不越下界、不短于 minLen；放不下时保最短时长', () => {
    property(({ z, b, to, minLen }) => {
      const out = clampResizeStart(z, to, b, minLen)
      const min = Math.min(b.lo, z.start)
      if (out.end !== z.end) return bad(out, '终点被改动')
      if (z.end - minLen < min) return out.start === z.end - minLen ? null : bad(out, '回退值不对')
      if (out.start < min) return bad(out, '越界')
      return out.end - out.start >= minLen - EPS ? null : bad(out, '短于 minLen')
    })
  })

  it('clampResizeEnd：不越上界、不短于 minLen；放不下时停在上界', () => {
    property(({ z, b, to, minLen, grid }) => {
      const out = clampResizeEnd(z, to, b, minLen, grid)
      const max = Math.max(b.hi, z.end)
      if (out.start !== z.start) return bad(out, '起点被改动')
      if (z.start + minLen > max) return out.end === max ? null : bad(out, '回退值不对')
      if (out.end > max) return bad(out, '越界')
      return out.end - out.start >= minLen - EPS ? null : bad(out, '短于 minLen')
    })
  })
})

describe('性质：裁剪', () => {
  it('clampTrimStart：不小于 0、不短于 minLen；放不下时保最短时长', () => {
    property(({ z, to, minLen }) => {
      const out = clampTrimStart(to, z, minLen)
      if (out.end !== z.end) return bad(out, '终点被改动')
      if (z.end - minLen < 0) return out.start === z.end - minLen ? null : bad(out, '回退值不对')
      if (out.start < 0) return bad(out, '越界')
      return out.end - out.start >= minLen - EPS ? null : bad(out, '短于 minLen')
    })
  })

  it('clampTrimEnd：不超过时长、不短于 minLen；放不下时停在时长', () => {
    property(({ z, to, duration, minLen }) => {
      const out = clampTrimEnd(to, z, duration, minLen)
      if (out.start !== z.start) return bad(out, '起点被改动')
      if (z.start + minLen > duration) return out.end === duration ? null : bad(out, '回退值不对')
      if (out.end > duration) return bad(out, '越界')
      return out.end - out.start >= minLen - EPS ? null : bad(out, '短于 minLen')
    })
  })
})

describe('放不下时的回退（维持原行为）', () => {
  const z = { start: 0.2, end: 0.8123456 }
  const b = { lo: 0.1, hi: 0.6 }
  it('平移：原样返回', () => {
    expect(clampMove(z, 1, b)).toEqual(z)
  })
  it('拖起点 / 裁剪起点：保最短时长，即使越过下界', () => {
    expect(clampResizeStart(z, 0, b, 1).start).toBe(z.end - 1)
    expect(clampTrimStart(0, z, 1).start).toBe(z.end - 1)
  })
  it('拖终点 / 裁剪终点：停在上界，即使短于最短时长', () => {
    expect(clampResizeEnd(z, 9, b, 1).end).toBe(z.end)
    expect(clampTrimEnd(9, z, 0.9000004, 1).end).toBe(0.9000004)
  })
})

describe('非整毫秒边界的反例', () => {
  it('平移到后一段起点', () => {
    const out = clampMove({ start: 1, end: 3 }, 100, { lo: 0, hi: 6.5715512 })
    expect(out.end).toBe(6.5715512)
    expect(out.end - out.start).toBeCloseTo(2, 9)
  })
  it('左端拖到前一段终点', () => {
    expect(clampResizeStart({ start: 5, end: 8 }, 0, { lo: 4.1274941, hi: 9 }, 0.5).start).toBe(4.1274941)
  })
  it('裁剪终点拖到录制末尾', () => {
    expect(clampTrimEnd(99, { start: 0, end: 5 }, 11.1229946, 1).end).toBe(11.1229946)
  })
})
