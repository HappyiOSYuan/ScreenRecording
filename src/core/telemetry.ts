import type { ClickEvent, CursorSample, KeyEvent, Telemetry, WindowFrameSample } from './types'

export interface ParsedTelemetry extends Telemetry {
  badLines: number
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/**
 * 解析 cursor.jsonl。每行一个 JSON：
 *  - 位置 {"t","x","y","buttons"}
 *  - 点击 {"t","type":"down"|"up","button","x","y","buttons"}
 *  - 窗口 {"t","type":"window","x","y","w","h"}
 *  - 按键 {"t","type":"key","caret"?:{"x","y","w","h"}}（不含按键内容）
 * 坏行跳过并计数，不抛错；三类结果各自按 t 排序（t 可能为负，保留）。
 */
export function parseCursorJsonl(text: string): ParsedTelemetry {
  const samples: CursorSample[] = []
  const clicks: ClickEvent[] = []
  const windowFrames: WindowFrameSample[] = []
  const keys: KeyEvent[] = []
  let badLines = 0

  const lines = text.split('\n')
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '') continue
    let o: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        badLines++
        continue
      }
      o = parsed as Record<string, unknown>
    } catch {
      badLines++
      continue
    }
    const { t, x, y } = o
    if (!isNum(t)) {
      badLines++
      continue
    }
    const type = o.type
    if (type === undefined) {
      if (!isNum(x) || !isNum(y)) {
        badLines++
        continue
      }
      samples.push({ t, x, y, buttons: isNum(o.buttons) ? o.buttons : 0 })
    } else if (type === 'down' || type === 'up') {
      if (!isNum(x) || !isNum(y)) {
        badLines++
        continue
      }
      clicks.push({
        t,
        type,
        button: isNum(o.button) ? o.button : 0,
        x,
        y,
        buttons: isNum(o.buttons) ? o.buttons : 0
      })
    } else if (type === 'key') {
      const c = o.caret
      if (c !== null && typeof c === 'object' && !Array.isArray(c)) {
        const { x: cx, y: cy, w: cw, h: ch } = c as Record<string, unknown>
        if (isNum(cx) && isNum(cy)) {
          keys.push({ t, caret: { x: cx, y: cy, w: isNum(cw) ? cw : 0, h: isNum(ch) ? ch : 0 } })
          continue
        }
      }
      keys.push({ t })
    } else if (type === 'window') {
      if (!isNum(x) || !isNum(y) || !isNum(o.w) || !isNum(o.h)) {
        badLines++
        continue
      }
      windowFrames.push({ t, x, y, w: o.w, h: o.h })
    } else {
      badLines++
    }
  }

  samples.sort((a, b) => a.t - b.t)
  clicks.sort((a, b) => a.t - b.t)
  windowFrames.sort((a, b) => a.t - b.t)
  keys.sort((a, b) => a.t - b.t)
  return { samples, clicks, windowFrames, keys, badLines }
}

/** 打字段：相邻两次按键间隔 < gap 的按键连成一段。 */
export interface TypingSegment {
  tStart: number
  tEnd: number
  keys: KeyEvent[]
}

export const TYPING_GAP = 1.5

export function typingSegments(keys: KeyEvent[], gap = TYPING_GAP): TypingSegment[] {
  const out: TypingSegment[] = []
  let cur: TypingSegment | null = null
  for (const k of keys) {
    if (cur && k.t - cur.tEnd < gap) {
      cur.keys.push(k)
      cur.tEnd = k.t
    } else {
      cur = { tStart: k.t, tEnd: k.t, keys: [k] }
      out.push(cur)
    }
  }
  return out
}

/**
 * 一段打字内每个按键的有效插入点：自己有就用自己的；没有就用段内时间上最近的插入点（前后都算，距离相等取前者）；
 * 整段都没有则全为 undefined（调用方退回点击位置或光标位置）。
 */
export function resolveSegmentCarets(keys: KeyEvent[]): (KeyEvent['caret'] | undefined)[] {
  const withCaret: number[] = []
  keys.forEach((k, i) => {
    if (k.caret) withCaret.push(i)
  })
  if (withCaret.length === 0) return keys.map(() => undefined)
  let j = 0 // withCaret 中第一个下标 >= i 的位置
  return keys.map((k, i) => {
    if (k.caret) return k.caret
    while (j < withCaret.length && withCaret[j] < i) j++
    const next = j < withCaret.length ? keys[withCaret[j]] : undefined
    const prev = j > 0 ? keys[withCaret[j - 1]] : undefined
    if (!prev) return next?.caret
    if (!next) return prev.caret
    return k.t - prev.t <= next.t - k.t ? prev.caret : next.caret
  })
}
