import { describe, expect, it } from 'vitest'
import { httpsUrl, MAX_NOTES_CHARS, parseInline, parseMarkdown, type Block, type Inline } from './markdown'

const links = (blocks: Block[]): string[] =>
  blocks
    .flatMap((b): Inline[] => (b.type === 'list' ? b.items.flat() : b.inline))
    .flatMap((i) => (i.type === 'link' ? [i.url] : []))

describe('更新说明的 Markdown', () => {
  it('标题、列表、段落、粗体、行内代码、链接', () => {
    const blocks = parseMarkdown('## 新增\n\n- **更新**：见 [说明](https://example.com/a)\n- 支持 `zh`\n  和 en\n\n一段\n话')
    expect(blocks).toEqual([
      { type: 'heading', inline: [{ type: 'text', text: '新增' }] },
      {
        type: 'list',
        items: [
          [
            { type: 'bold', text: '更新' },
            { type: 'text', text: '：见 ' },
            { type: 'link', text: '说明', url: 'https://example.com/a' }
          ],
          [
            { type: 'text', text: '支持 ' },
            { type: 'code', text: 'zh' },
            { type: 'text', text: ' 和 en' }
          ]
        ]
      },
      { type: 'paragraph', inline: [{ type: 'text', text: '一段 话' }] }
    ])
  })

  it('脚本和 HTML 只是文字', () => {
    const src = '<script>alert(1)</script>\n\n- <img src=x onerror=alert(1)>'
    expect(parseMarkdown(src)).toEqual([
      { type: 'paragraph', inline: [{ type: 'text', text: '<script>alert(1)</script>' }] },
      { type: 'list', items: [[{ type: 'text', text: '<img src=x onerror=alert(1)>' }]] }
    ])
  })

  it('词中间的下划线不当粗体', () => {
    for (const s of ['window.__a=1;window.__b', 'my__file__name']) expect(parseInline(s)).toEqual([{ type: 'text', text: s }])
    expect(parseInline('__粗__')).toEqual([{ type: 'bold', text: '粗' }])
  })

  it('链接只认 https，图片不加载', () => {
    const bad = [
      '[a](javascript:alert)',
      '[b](http://example.com)',
      '[c](file:///etc/passwd)',
      '[d](data:text/html,x)',
      '[e](//example.com)',
      '[f](相对路径)',
      '[g](JaVaScRiPt:x)',
      '![h](https://example.com/track.png)'
    ]
    expect(links(parseMarkdown(bad.join('\n\n')))).toEqual([])
    expect(parseInline('[a](javascript:alert)')).toEqual([{ type: 'text', text: 'a' }])
    expect(httpsUrl('HTTPS://Example.com/x')).toBe('https://example.com/x')
    expect(httpsUrl(42)).toBeNull()
  })

  it('超长和刻意构造的内容很快处理完', () => {
    const started = Date.now()
    for (const s of ['**'.repeat(50_000), '['.repeat(50_000), '[a]('.repeat(20_000), '`'.repeat(50_000), '- x\n'.repeat(20_000), 'a'.repeat(1_000_000)]) {
      parseMarkdown(s)
    }
    expect(Date.now() - started).toBeLessThan(3000)
    const [p] = parseMarkdown('a'.repeat(MAX_NOTES_CHARS * 3))
    expect((p as { inline: { text: string }[] }).inline[0].text).toHaveLength(MAX_NOTES_CHARS + 1)
  })
})
