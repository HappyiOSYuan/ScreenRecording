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

  it('button：字符串 left / right 转成 0 / 1，数字照旧，其余为 0', () => {
    const text = ['"left"', '"right"', '2', '"middle"', 'null']
      .map((b, i) => `{"t":${i},"type":"down","button":${b},"x":0,"y":0,"buttons":1}`)
      .join('\n')
    const r = parseCursorJsonl(text)
    expect(r.clicks.map((c) => c.button)).toEqual([0, 1, 2, 0, 0])
    expect(r.badLines).toBe(0)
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

describe('光标样式与滚轮行', () => {
  /** 只有签名和 IHDR 的最小 PNG 头，够解析器读出宽高 */
  const png = (w: number, h: number): string => {
    const b = Buffer.alloc(24)
    b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
    b.writeUInt32BE(13, 8)
    b.write('IHDR', 12, 'ascii')
    b.writeUInt32BE(w, 16)
    b.writeUInt32BE(h, 20)
    return b.toString('base64')
  }
  const image = (id: unknown, extra: object = {}): string =>
    JSON.stringify({ t: 0, type: 'cursorImage', id, kind: 'ibeam', w: 9, h: 18, hx: 4, hy: 9, ...extra })
  const shape = (t: number, id: unknown): string => JSON.stringify({ t, type: 'shape', id })

  it('解析三种行', () => {
    const r = parseCursorJsonl(
      [
        image(0),
        image(1, { kind: 'custom', png: png(64, 64) }),
        shape(2, 1),
        shape(1, 0),
        '{"t":3,"type":"shape","hidden":true}',
        '{"t":4,"type":"scroll","x":1,"y":2,"dx":0,"dy":-3}'
      ].join('\n')
    )
    expect(r.badLines).toBe(0)
    expect(r.cursorImages).toEqual([
      { t: 0, id: 0, kind: 'ibeam', w: 9, h: 18, hx: 4, hy: 9 },
      { t: 0, id: 1, kind: 'custom', w: 9, h: 18, hx: 4, hy: 9, png: png(64, 64) }
    ])
    expect(r.shapes).toEqual([
      { t: 1, id: 0, hidden: false },
      { t: 2, id: 1, hidden: false },
      { t: 3, id: null, hidden: true }
    ])
    expect(r.scrolls).toEqual([{ t: 4, x: 1, y: 2, dx: 0, dy: -3 }])
  })

  it('字段非法计入坏行；引用不存在的 id 按箭头', () => {
    const bad = [
      image(-1),
      image(1.5),
      image('2'),
      image(3, { kind: 'laser' }),
      image(4, { w: 0 }),
      image(5, { hx: null }),
      image(6, { kind: 'custom' }),
      image(7, { kind: 'custom', png: 'not base64 !!'.repeat(4) }),
      image(8, { kind: 'custom', png: Buffer.from('x'.repeat(30)).toString('base64') }),
      shape(1, 'a'),
      '{"t":1,"type":"shape"}',
      '{"t":1,"type":"scroll","x":1,"y":2,"dx":0}'
    ]
    const r = parseCursorJsonl([...bad, shape(2, 6), shape(3, 99)].join('\n'))
    expect(r.badLines).toBe(bad.length)
    expect(r.cursorImages).toEqual([])
    expect(r.scrolls).toEqual([])
    expect(r.shapes.map((s) => s.id)).toEqual([null, null])
    expect(parseCursorJsonl([image(0), image(0)].join('\n')).badLines).toBe(1)
  })

  it('超过尺寸或种数上限的图像按箭头，不算坏行', () => {
    const big = parseCursorJsonl(
      [
        image(0, { kind: 'custom', png: png(256, 256) }),
        image(1, { kind: 'custom', png: png(257, 16) }),
        shape(1, 0),
        shape(2, 1)
      ].join('\n')
    )
    expect(big.badLines).toBe(0)
    expect(big.shapes.map((s) => s.id)).toEqual([0, null])

    const many = parseCursorJsonl(
      [...Array.from({ length: 65 }, (_, i) => image(i)), shape(1, 63), shape(2, 64)].join('\n')
    )
    expect(many.badLines).toBe(0)
    expect(many.cursorImages).toHaveLength(64)
    expect(many.shapes.map((s) => s.id)).toEqual([63, null])
  })

  it('旧录像：三个数组为空', () => {
    const r = parseCursorJsonl(fixtureCursorText())
    expect([r.cursorImages, r.shapes, r.scrolls]).toEqual([[], [], []])
  })
})
