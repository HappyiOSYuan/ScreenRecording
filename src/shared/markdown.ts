// 更新说明的 Markdown 子集：标题、列表、段落、粗体、行内代码、链接。
// 内容来自外部，只产出数据，页面按文本节点输出；其余写法（HTML、图片等）都当文字。

export type Inline =
  | { type: 'text'; text: string }
  | { type: 'bold'; text: string }
  | { type: 'code'; text: string }
  | { type: 'link'; text: string; url: string }

export type Block =
  | { type: 'heading'; inline: Inline[] }
  | { type: 'paragraph'; inline: Inline[] }
  | { type: 'list'; items: Inline[][] }

/** 超过这个长度的说明只显示开头 */
export const MAX_NOTES_CHARS = 20_000

/** 只认 https 链接 */
export function httpsUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  try {
    const u = new URL(raw)
    return u.protocol === 'https:' ? u.href : null
  } catch {
    return null
  }
}

// 每个分支的重复都有界或不嵌套：恶意输入不会引起回溯爆炸。
// 下划线粗体不认词中间的（window.__name 不是粗体）
const INLINE =
  /\*\*([^*\n]{1,500})\*\*|(?<![\p{L}\p{N}_.])__([^_\n]{1,500})__(?![\p{L}\p{N}_])|`([^`\n]{1,500})`|(!?)\[([^[\]\n]{0,300})\]\(([^()\s]{0,2000})\)/gu

export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  const push = (t: string): void => {
    if (!t) return
    const last = out[out.length - 1]
    if (last?.type === 'text') last.text += t
    else out.push({ type: 'text', text: t })
  }
  let from = 0
  for (const m of text.matchAll(INLINE)) {
    push(text.slice(from, m.index))
    from = m.index + m[0].length
    const [, b1, b2, code, image, label, href] = m
    if (b1 !== undefined || b2 !== undefined) out.push({ type: 'bold', text: (b1 ?? b2) as string })
    else if (code !== undefined) out.push({ type: 'code', text: code })
    else {
      const url = image ? null : httpsUrl(href)
      if (url) out.push({ type: 'link', text: label || url, url })
      else push(label)
    }
  }
  push(text.slice(from))
  return out
}

export function parseMarkdown(source: string): Block[] {
  const capped = source.length > MAX_NOTES_CHARS ? `${source.slice(0, MAX_NOTES_CHARS)}…` : source
  const blocks: Block[] = []
  let paragraph: string[] = []
  let items: string[] = []
  const flush = (): void => {
    if (paragraph.length) blocks.push({ type: 'paragraph', inline: parseInline(paragraph.join(' ')) })
    if (items.length) blocks.push({ type: 'list', items: items.map(parseInline) })
    paragraph = []
    items = []
  }
  for (const raw of capped.split(/\r?\n/)) {
    const line = raw.trim()
    // 空行、代码围栏、分隔线、HTML 注释行
    if (!line || line.startsWith('```') || /^([-*_])\1{2,}$/.test(line) || (line.startsWith('<!--') && line.endsWith('-->'))) {
      flush()
      continue
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(line)
    if (heading) {
      flush()
      blocks.push({ type: 'heading', inline: parseInline(heading[1].replace(/\s#+$/, '')) })
      continue
    }
    const item = /^(?:[-*+]|\d{1,9}[.)])\s+(.*)$/.exec(line)
    if (item) {
      if (paragraph.length) flush()
      items.push(item[1])
    } else if (items.length && /^\s/.test(raw)) {
      items[items.length - 1] += ` ${line}`
    } else {
      if (items.length) flush()
      paragraph.push(line)
    }
  }
  flush()
  return blocks
}
