import type {
  ClickEvent,
  CursorImage,
  CursorKind,
  CursorSample,
  KeyEvent,
  ScrollEvent,
  ShapeEvent,
  Telemetry,
  WindowFrameSample
} from './types'

export interface ParsedTelemetry extends Telemetry {
  badLines: number
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)

/** 图像最长边（像素）与每次录制的图像种数上限；超出的按箭头处理（不算坏行） */
export const MAX_CURSOR_IMAGE_SIDE = 256
export const MAX_CURSOR_IMAGES = 64

const CURSOR_KINDS: readonly string[] = [
  'arrow',
  'ibeam',
  'pointer',
  'openHand',
  'closedHand',
  'crosshair',
  'notAllowed',
  'resizeEW',
  'resizeNS',
  'resizeNWSE',
  'resizeNESW',
  'custom'
]

const isId = (v: unknown): v is number => isNum(v) && Number.isInteger(v) && v >= 0

/** 读 PNG 的像素宽高；不是合法 base64 或不是 PNG 返回 null。 */
function pngSize(png: unknown): { w: number; h: number } | null {
  if (typeof png !== 'string' || png.length < 32 || png.length % 4 !== 0) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(png)) return null
  // 前 24 字节：8 字节签名、IHDR 块长度与类型、宽、高
  const head = atob(png.slice(0, 32))
  if (!head.startsWith('\x89PNG\r\n\x1a\n') || head.slice(12, 16) !== 'IHDR') return null
  const u32 = (at: number): number =>
    ((head.charCodeAt(at) << 24) |
      (head.charCodeAt(at + 1) << 16) |
      (head.charCodeAt(at + 2) << 8) |
      head.charCodeAt(at + 3)) >>>
    0
  return { w: u32(16), h: u32(20) }
}

/**
 * 解析 cursor.jsonl。每行一个 JSON：
 *  - 位置 {"t","x","y","buttons"}
 *  - 点击 {"t","type":"down"|"up","button":"left"|"right","x","y","buttons"}（left → 0，right → 1）
 *  - 窗口 {"t","type":"window","x","y","w","h"}
 *  - 按键 {"t","type":"key","caret"?:{"x","y","w","h"}}（不含按键内容）
 *  - 图像 {"t","type":"cursorImage","id","kind","w","h","hx","hy","png"?}（custom 才有 png）
 *  - 样式 {"t","type":"shape","id"} 或 {"t","type":"shape","hidden":true}
 *  - 滚轮 {"t","type":"scroll","x","y","dx","dy"}
 * 坏行跳过并计数，不抛错；各类结果分别按 t 排序（t 可能为负，保留）。
 */
export function parseCursorJsonl(text: string): ParsedTelemetry {
  const samples: CursorSample[] = []
  const clicks: ClickEvent[] = []
  const windowFrames: WindowFrameSample[] = []
  const keys: KeyEvent[] = []
  const cursorImages: CursorImage[] = []
  const shapes: ShapeEvent[] = []
  const scrolls: ScrollEvent[] = []
  const imageIds = new Set<number>()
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
        // 两个平台的录制程序写的是 "left" / "right"
        button: isNum(o.button) ? o.button : o.button === 'right' ? 1 : 0,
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
    } else if (type === 'cursorImage') {
      const { id, kind, w, h, hx, hy } = o
      const size = kind === 'custom' ? pngSize(o.png) : null
      if (
        !isId(id) ||
        imageIds.has(id) ||
        typeof kind !== 'string' ||
        !CURSOR_KINDS.includes(kind) ||
        !isNum(w) ||
        !isNum(h) ||
        w <= 0 ||
        h <= 0 ||
        !isNum(hx) ||
        !isNum(hy) ||
        (kind === 'custom' && !size)
      ) {
        badLines++
        continue
      }
      imageIds.add(id)
      if (imageIds.size > MAX_CURSOR_IMAGES) continue
      const image: CursorImage = { t, id, kind: kind as CursorKind, w, h, hx, hy }
      if (size) {
        if (Math.max(size.w, size.h) > MAX_CURSOR_IMAGE_SIDE) continue
        image.png = o.png as string
      }
      cursorImages.push(image)
    } else if (type === 'shape') {
      if (o.hidden === true) shapes.push({ t, id: null, hidden: true })
      else if (isId(o.id)) shapes.push({ t, id: o.id, hidden: false })
      else badLines++
    } else if (type === 'scroll') {
      const { dx, dy } = o
      if (!isNum(x) || !isNum(y) || !isNum(dx) || !isNum(dy)) {
        badLines++
        continue
      }
      scrolls.push({ t, x, y, dx, dy })
    } else {
      badLines++
    }
  }

  // 全部读完再查引用：没有可用图像的 id 按箭头处理
  const usable = new Set(cursorImages.map((c) => c.id))
  for (const s of shapes) if (s.id !== null && !usable.has(s.id)) s.id = null

  samples.sort((a, b) => a.t - b.t)
  clicks.sort((a, b) => a.t - b.t)
  windowFrames.sort((a, b) => a.t - b.t)
  keys.sort((a, b) => a.t - b.t)
  cursorImages.sort((a, b) => a.t - b.t)
  shapes.sort((a, b) => a.t - b.t)
  scrolls.sort((a, b) => a.t - b.t)
  return { samples, clicks, windowFrames, keys, cursorImages, shapes, scrolls, badLines }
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
