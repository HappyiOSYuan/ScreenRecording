import { describe, expect, it } from 'vitest'
import { fixtureCursorText } from './__fixtures__/load'
import { parseCursorJsonl, resolveSegmentCarets, typingSegments } from './telemetry'

describe('parseCursorJsonl', () => {
  it('解析真实 fixture：1005 条位置采样、0 个点击、0 坏行', () => {
    const r = parseCursorJsonl(fixtureCursorText())
    expect(r.samples).toHaveLength(1005)
    expect(r.clicks).toHaveLength(0)
    expect(r.windowFrames).toHaveLength(0)
    expect(r.badLines).toBe(0)
    expect(r.samples[0].t).toBeLessThan(0)
    for (let i = 1; i < r.samples.length; i++) expect(r.samples[i].t).toBeGreaterThanOrEqual(r.samples[i - 1].t)
  })

  it('解析点击和窗口行，并按 t 排序', () => {
    const text = [
      '{"t":2.0,"type":"up","button":0,"x":5,"y":6,"buttons":0}',
      '{"t":1.0,"type":"down","button":0,"x":5,"y":6,"buttons":1}',
      '{"t":0.5,"type":"window","x":10,"y":20,"w":800,"h":600}',
      '{"t":-0.1,"x":1,"y":2,"buttons":0}',
      '{"t":0.1,"x":3,"y":4,"buttons":1}'
    ].join('\n')
    const r = parseCursorJsonl(text)
    expect(r.badLines).toBe(0)
    expect(r.clicks.map((c) => c.type)).toEqual(['down', 'up'])
    expect(r.windowFrames).toEqual([{ t: 0.5, x: 10, y: 20, w: 800, h: 600 }])
    expect(r.samples.map((s) => s.t)).toEqual([-0.1, 0.1])
  })

  it('坏行跳过并计数，不抛错', () => {
    const text = [
      '{"t":0,"x":1,"y":2,"buttons":0}',
      'not json',
      '{"t":"x","x":1,"y":2}',
      '{"t":1,"type":"mystery"}',
      '[1,2]',
      '{"t":1,"type":"window","x":1}',
      '',
      '{"t":2,"x":3,"y":4,"buttons":0}'
    ].join('\n')
    const r = parseCursorJsonl(text)
    expect(r.samples).toHaveLength(2)
    expect(r.badLines).toBe(5)
  })
})

describe('key 事件', () => {
  it('解析带/不带插入点的 key，旧录制没有 key 时为空数组', () => {
    const r = parseCursorJsonl(
      [
        '{"t":1.5,"type":"key","caret":{"x":10,"y":20,"w":0,"h":30}}',
        '{"t":1.0,"type":"key"}',
        '{"t":2,"type":"key","caret":{"x":"a"}}',
        '{"t":0.5,"x":1,"y":2,"buttons":0}'
      ].join('\n')
    )
    expect(r.keys).toEqual([{ t: 1.0 }, { t: 1.5, caret: { x: 10, y: 20, w: 0, h: 30 } }, { t: 2 }])
    expect(r.badLines).toBe(0)
    expect(parseCursorJsonl('{"t":0,"x":1,"y":2,"buttons":0}\n').keys).toEqual([])
  })

  it('相邻按键间隔 < 1.5s 连成一段', () => {
    const segs = typingSegments([1, 1.5, 2.9, 4.5, 4.6].map((t) => ({ t })))
    expect(segs.map((s) => [s.tStart, s.tEnd])).toEqual([
      [1, 2.9],
      [4.5, 4.6]
    ])
  })

  it('resolveSegmentCarets：自己有用自己的，没有用时间最近的（前后都算，等距取前），整段没有则全空', () => {
    const c = (x: number) => ({ x, y: 0, w: 0, h: 10 })
    const keys = [
      { t: 1 },
      { t: 1.1, caret: c(100) },
      { t: 1.2 },
      { t: 1.5 },
      { t: 1.9, caret: c(200) },
      { t: 2.0 },
      { t: 2.1 }
    ]
    const r = resolveSegmentCarets(keys)
    expect(r.map((v) => v?.x)).toEqual([100, 100, 100, 100, 200, 200, 200])
    // 1.2 离 1.1 最近；1.5 离 1.9 的距离 0.4、离 1.1 的距离 0.4，等距取前者
    expect(resolveSegmentCarets([{ t: 0 }, { t: 0.5 }]).every((v) => v === undefined)).toBe(true)
    expect(resolveSegmentCarets([])).toEqual([])
  })
})
