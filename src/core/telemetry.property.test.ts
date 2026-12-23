import { describe, expect, it } from 'vitest'
import { forAll, type Rand } from './__fixtures__/random'
import { parseCursorJsonl, resolveSegmentCarets } from './telemetry'
import type { KeyEvent } from './types'

/** 每种记录内时间互不相同的合法行（同一时刻的并列顺序本来就取决于行序） */
function goodLines(r: Rand): string[] {
  const n = r.int(0, 40)
  const times = r.shuffle(Array.from({ length: 400 }, (_, i) => (i - 20) / 10)).slice(0, n)
  let imageId = 0
  return times.map((t) => {
    const x = r.int(0, 2000)
    const y = r.int(0, 1200)
    const kind = r.pick(['sample', 'click', 'window', 'key', 'image', 'shape', 'scroll'] as const)
    const line = {
      sample: { t, x, y, buttons: r.int(0, 1) },
      click: { t, type: r.pick(['down', 'up']), button: r.pick(['left', 'right']), x, y, buttons: 1 },
      window: { t, type: 'window', x, y, w: 800, h: 600 },
      key: r.bool() ? { t, type: 'key' } : { t, type: 'key', caret: { x, y, w: 1, h: 20 } },
      image: { t, type: 'cursorImage', id: imageId++, kind: 'arrow', w: 16, h: 16, hx: 1, hy: 1 },
      shape: r.bool() ? { t, type: 'shape', hidden: true } : { t, type: 'shape', id: r.int(0, 5) },
      scroll: { t, type: 'scroll', x, y, dx: 0, dy: r.int(-5, 5) }
    }[kind]
    return JSON.stringify(line)
  })
}

const BAD = [
  '{',
  'null',
  '[1,2]',
  '"text"',
  '42',
  '{"x":1,"y":2}',
  '{"t":"1","x":1,"y":2}',
  '{"t":1,"x":1}',
  '{"t":1,"x":1e999,"y":2}',
  '{"t":1,"type":"down","x":1}',
  '{"t":1,"type":"window","x":1,"y":1,"w":1}',
  '{"t":1,"type":"scroll","x":1,"y":1,"dx":1}',
  '{"t":1,"type":"shape"}',
  '{"t":1,"type":"cursorImage","id":-1,"kind":"arrow","w":1,"h":1,"hx":0,"hy":0}',
  '{"t":1,"type":"cursorImage","id":900,"kind":"custom","w":1,"h":1,"hx":0,"hy":0,"png":"abc"}',
  '{"t":1,"type":"nope"}'
]

describe('属性：cursor.jsonl 解析', () => {
  it('[解析不变量] 任意位置插入坏行：不抛错，坏行数正确，其余结果不变', () => {
    forAll(
      300,
      (r) => {
        const good = goodLines(r)
        const bad = Array.from({ length: r.int(1, 8) }, () => r.pick(BAD))
        const mixed = good.slice()
        for (const b of bad) mixed.splice(r.int(0, mixed.length), 0, b)
        return { good, mixed, bad: bad.length }
      },
      ({ good, mixed, bad }) => {
        const clean = parseCursorJsonl(good.join('\n'))
        expect(clean.badLines).toBe(0)
        expect(parseCursorJsonl(mixed.join('\r\n') + '\n\n')).toEqual({ ...clean, badLines: bad })
      }
    )
  })

  it('[解析不变量] 行顺序打乱后结果一致', () => {
    forAll(
      300,
      (r) => {
        const lines = goodLines(r)
        return { lines, shuffled: r.shuffle(lines) }
      },
      ({ lines, shuffled }) => {
        expect(parseCursorJsonl(shuffled.join('\n'))).toEqual(parseCursorJsonl(lines.join('\n')))
      }
    )
  })

  it('[右键被解析成左键] button 为 "left"/"right" 时分别得到 0/1', () => {
    forAll(
      100,
      (r) => Array.from({ length: r.int(1, 20) }, (_, i) => ({ t: i, button: r.pick(['left', 'right']) })),
      (clicks) => {
        const text = clicks.map((c) => JSON.stringify({ ...c, type: 'down', x: 1, y: 1 })).join('\n')
        expect(parseCursorJsonl(text).clicks.map((c) => c.button)).toEqual(clicks.map((c) => (c.button === 'right' ? 1 : 0)))
      }
    )
  })
})

describe('属性：打字段内补插入点', () => {
  it('[拿不到插入点时镜头退回鼠标] 段内只要有插入点，每个按键都得到时间上最近的那个', () => {
    forAll(
      300,
      (r) => {
        let t = 0
        const keys: KeyEvent[] = Array.from({ length: r.int(1, 30) }, (_, i) => {
          t += r.int(1, 8) / 10
          return r.bool(0.3) ? { t, caret: { x: i, y: i, w: 1, h: 1 } } : { t }
        })
        return keys
      },
      (keys) => {
        const out = resolveSegmentCarets(keys)
        const known = keys.filter((k) => k.caret)
        keys.forEach((k, i) => {
          // 距离相等取前者：known 按时间排序，只有严格更近才换
          let best = known[0]
          for (const c of known) if (Math.abs(c.t - k.t) < Math.abs(best.t - k.t)) best = c
          expect(out[i]).toEqual(k.caret ?? best?.caret)
        })
      }
    )
  })
})
