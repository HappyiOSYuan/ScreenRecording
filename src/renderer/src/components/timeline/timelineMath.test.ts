import { describe, expect, it } from 'vitest'
import {
  anchoredViewStart,
  buildTicks,
  clampMove,
  clampResizeEnd,
  clampResizeStart,
  clampTrimEnd,
  clampTrimStart,
  clampViewStart,
  formatTick,
  layoutBlocks,
  pxPerSecond,
  scrollThumb,
  showsLabel,
  snap,
  stepLevel,
  tickStep,
  timeToX,
  xToTime,
  zoomBounds,
  type Viewport
} from './timelineMath'

const vp = (over: Partial<Viewport> = {}): Viewport => ({ duration: 180, level: 1, viewStart: 0, width: 600, ...over })

describe('时间 ↔ 像素', () => {
  it('100% 时整条录制铺满轨道', () => {
    expect(pxPerSecond(vp())).toBeCloseTo(600 / 180)
    expect(timeToX(90, vp())).toBeCloseTo(300)
    expect(xToTime(300, vp())).toBeCloseTo(90)
  })
  it('放大后按 viewStart 偏移', () => {
    const v = vp({ level: 4, viewStart: 60 })
    expect(pxPerSecond(v)).toBeCloseTo(600 / 45)
    expect(timeToX(60, v)).toBeCloseTo(0)
    expect(xToTime(timeToX(75.5, v), v)).toBeCloseTo(75.5)
  })
  it('viewStart 夹在合法范围', () => {
    expect(clampViewStart(-5, 180, 2)).toBe(0)
    expect(clampViewStart(500, 180, 2)).toBe(90)
    expect(clampViewStart(10, 180, 1)).toBe(0)
  })
  it('档位在 1/2/4/8 间步进，到头不动', () => {
    expect(stepLevel(1, 1)).toBe(2)
    expect(stepLevel(4, 1)).toBe(8)
    expect(stepLevel(8, 1)).toBe(8)
    expect(stepLevel(1, -1)).toBe(1)
    expect(stepLevel(2, -1)).toBe(1)
  })
  it('锚点换档后相对位置不变', () => {
    const old = { duration: 180, level: 1, viewStart: 0 }
    const vs = anchoredViewStart(90, old, 2)
    expect(vs).toBeCloseTo(45) // 90s 仍在可视区域正中
    expect(anchoredViewStart(0, old, 8)).toBe(0)
  })
})

describe('刻度', () => {
  it('步长按可视时长（handoff §4.1）', () => {
    expect(tickStep(6)).toBe(2)
    expect(tickStep(15)).toBe(2)
    expect(tickStep(22.5)).toBe(5)
    expect(tickStep(42)).toBe(10)
    expect(tickStep(90)).toBe(15)
    expect(tickStep(180)).toBe(30)
    expect(tickStep(600)).toBe(60)
    expect(tickStep(1800)).toBe(300)
    expect(tickStep(7200)).toBe(600)
  })
  it('刻度落在步长整数倍，且在可视范围内', () => {
    expect(buildTicks(0, 180, 30, 180)).toEqual([0, 30, 60, 90, 120, 150, 180])
    expect(buildTicks(45, 45, 10, 180)).toEqual([50, 60, 70, 80, 90])
  })
  it('文字格式', () => {
    expect(formatTick(90, false)).toBe('01:30')
    expect(formatTick(3725, true)).toBe('1:02:05')
  })
})

describe('吸附', () => {
  it('吸附到 0.1 秒', () => {
    expect(snap(2.34)).toBeCloseTo(2.3)
    expect(snap(2.36)).toBeCloseTo(2.4)
  })
})

describe('片段拖动约束', () => {
  const zooms = [
    { id: 'a', start: 2, end: 5 },
    { id: 'b', start: 8, end: 10 },
    { id: 'c', start: 12, end: 14 }
  ]
  const trim = { start: 0, end: 20 }
  it('范围 = 相邻片段之间，且在裁剪内', () => {
    expect(zoomBounds(zooms, 'b', trim)).toEqual({ lo: 5, hi: 12 })
    expect(zoomBounds(zooms, 'a', trim)).toEqual({ lo: 0, hi: 8 })
    expect(zoomBounds(zooms, 'c', trim)).toEqual({ lo: 10, hi: 20 })
    expect(zoomBounds(zooms, 'c', { start: 3, end: 13 })).toEqual({ lo: 10, hi: 14 }) // 已伸出裁剪的部分保留
  })
  it('整体平移：长度不变，碰到相邻片段停住', () => {
    const b = zoomBounds(zooms, 'b', trim)
    expect(clampMove(zooms[1], 1.04, b)).toEqual({ start: 9, end: 11 })
    const r = clampMove(zooms[1], 5, b)
    expect(r).toEqual({ start: 10, end: 12 })
    expect(clampMove(zooms[1], -5, b)).toEqual({ start: 5, end: 7 })
  })
  it('拉长右端：不越过相邻片段；不短于最短时长', () => {
    const b = zoomBounds(zooms, 'b', trim)
    expect(clampResizeEnd(zooms[1], 30, b, 1)).toEqual({ start: 8, end: 12 })
    expect(clampResizeEnd(zooms[1], 8.2, b, 1)).toEqual({ start: 8, end: 9 })
  })
  it('拉左端：不越过前一个片段；不短于最短时长', () => {
    const b = zoomBounds(zooms, 'b', trim)
    expect(clampResizeStart(zooms[1], 0, b, 1)).toEqual({ start: 5, end: 10 })
    expect(clampResizeStart(zooms[1], 9.9, b, 1)).toEqual({ start: 9, end: 10 })
  })
  it('空隙放不下片段时不动', () => {
    expect(clampMove({ start: 0, end: 5 }, 1, { lo: 0, hi: 3 })).toEqual({ start: 0, end: 5 })
  })
})

describe('裁剪约束', () => {
  const trim = { start: 2, end: 8 }
  it('起点不越过终点 - 最短时长，不小于 0', () => {
    expect(clampTrimStart(7.9, trim, 1)).toEqual({ start: 7, end: 8 })
    expect(clampTrimStart(-3, trim, 1)).toEqual({ start: 0, end: 8 })
  })
  it('终点不早于起点 + 最短时长，不超过录制时长', () => {
    expect(clampTrimEnd(2.2, trim, 10, 1)).toEqual({ start: 2, end: 3 })
    expect(clampTrimEnd(99, trim, 10, 1)).toEqual({ start: 2, end: 10 })
  })
})

describe('片段排布', () => {
  it('极窄片段撑到 16px，以中点居中', () => {
    // 600px / 180s：1.2s ≈ 4px
    const [r] = layoutBlocks([{ id: 'a', start: 90, end: 91.2 }], vp())
    expect(r.width).toBe(16)
    expect(r.left + r.width / 2).toBeCloseTo(timeToX(90.6, vp()))
    expect(r.narrow).toBe(true)
    expect(showsLabel(r.width)).toBe(false)
  })
  it('不压到相邻片段', () => {
    const rects = layoutBlocks(
      [
        { id: 'a', start: 90, end: 91.2 },
        { id: 'b', start: 91.2, end: 100 }
      ],
      vp()
    )
    expect(rects[0].left + rects[0].width).toBeLessThanOrEqual(rects[1].left + 1e-6)
  })
  it('宽片段按真实比例，≥ 44px 显示文字', () => {
    const [r] = layoutBlocks([{ id: 'a', start: 0, end: 30 }], vp())
    expect(r.width).toBeCloseTo(100)
    expect(r.narrow).toBe(false)
    expect(showsLabel(r.width)).toBe(true)
  })
})

describe('滚动条', () => {
  it('滑块宽度 = 1/档位', () => {
    expect(scrollThumb(180, 4, 90)).toEqual({ left: 0.5, width: 0.25 })
    expect(scrollThumb(180, 1, 0)).toEqual({ left: 0, width: 1 })
  })
})
