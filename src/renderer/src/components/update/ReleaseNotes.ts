// 更新说明：把解析结果画成元素。文字全部走文本节点（不用 v-html）；链接交给系统浏览器。
import { computed, defineComponent, h, type VNode } from 'vue'
import { parseMarkdown, type Inline } from '@shared/markdown'

export default defineComponent({
  name: 'ReleaseNotes',
  props: { source: { type: String, required: true } },
  setup(props) {
    const blocks = computed(() => parseMarkdown(props.source))
    const open = (url: string) => (e: Event): void => {
      e.preventDefault()
      void window.api.appWindows.openExternal(url)
    }
    const inline = (parts: Inline[]): (VNode | string)[] =>
      parts.map((p) => {
        if (p.type === 'bold') return h('strong', p.text)
        if (p.type === 'code') return h('code', p.text)
        if (p.type === 'link') return h('a', { href: p.url, onClick: open(p.url), onAuxclick: open(p.url) }, p.text)
        return p.text
      })
    return () =>
      h(
        'div',
        { class: 'release-notes' },
        blocks.value.map((b) => {
          if (b.type === 'heading') return h('div', { class: 'rn-heading' }, inline(b.inline))
          if (b.type === 'paragraph') return h('p', inline(b.inline))
          return h(
            'ul',
            b.items.map((item) => h('li', [h('span', { class: 'rn-dot', 'aria-hidden': 'true' }), h('span', inline(item))]))
          )
        })
      )
  }
})
