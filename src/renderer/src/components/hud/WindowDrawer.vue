<script setup lang="ts">
// 窗口面板（画板 4–6）：宽 724，2 列网格；超过 4 个窗口时在面板内纵向滚动（视口最高 200）。
// 竖排：宽 368 单列，超过 5 个窗口时在面板内滚动（视口最高 416，屏幕矮时收缩）；↑ ↓ 逐项切换。
// 面板是一个 listbox：Tab 进入后焦点落在当前选中项，方向键在网格内移动并选中。
import { t } from '../../i18n'
import { computed, ref } from 'vue'
import type { WindowInfo } from '@shared/ipc'
import UiIcon from '../ui/UiIcon.vue'

const props = defineProps<{
  windows: WindowInfo[]
  selectedId: number | null
  degraded?: boolean
  /** 贴边竖排：单列 */
  vertical?: boolean
  /** 竖排滚动视口的最大高度 */
  maxHeight?: number
}>()
// select：高亮并记住该窗口；confirm：确认选择（点选 / Enter / 空格），由父级收起面板
const emit = defineEmits<{ select: [id: number]; confirm: [id: number] }>()

const scrollable = computed(() => !props.degraded && props.windows.length > (props.vertical ? 5 : 4))
const listEl = ref<HTMLElement | null>(null)

function thumbUrl(w: WindowInfo): string | null {
  // 缩略图文件固定为 <id>.png，加时间戳避免读到旧图
  return w.thumbnail ? `media://local/${encodeURIComponent(w.thumbnail)}?v=${Date.now()}` : null
}

function tabIndexOf(w: WindowInfo, i: number): number {
  const hasSelected = props.windows.some((x) => x.id === props.selectedId)
  return props.selectedId === w.id || (!hasSelected && i === 0) ? 0 : -1
}

function moveTo(index: number): void {
  const w = props.windows[index]
  if (!w) return
  emit('select', w.id)
  const el = listEl.value?.querySelector<HTMLElement>(`[data-window-id="${w.id}"]`)
  el?.focus()
  el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
}

function onClick(w: WindowInfo): void {
  emit('select', w.id)
  emit('confirm', w.id)
}

function onKey(e: KeyboardEvent, i: number, w: WindowInfo): void {
  const step = props.vertical ? 1 : 2
  const deltas: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -step, ArrowDown: step }
  const d = deltas[e.key]
  if (d !== undefined) {
    e.preventDefault()
    e.stopPropagation()
    const next = i + d
    if (next >= 0 && next < props.windows.length) moveTo(next)
    return
  }
  if (e.key === 'Enter') {
    e.preventDefault()
    e.stopPropagation()
    emit('select', w.id)
    emit('confirm', w.id)
  }
}
</script>

<template>
  <section :class="['panel', { scrollable, vertical }]" :aria-label="t('选择应用窗口')">
    <p v-if="degraded" id="window-list-unavailable" class="empty">{{ t('暂时无法读取窗口列表') }}</p>
    <div
      v-else
      ref="listEl"
      :class="['scroll', { limited: scrollable }]"
      :style="vertical && scrollable && maxHeight ? { maxHeight: `${maxHeight}px` } : undefined"
      role="listbox"
      :aria-label="t('窗口列表')"
    >
      <div class="grid">
        <button
          v-for="(w, i) in windows"
          :key="w.id"
          type="button"
          role="option"
          :aria-selected="selectedId === w.id"
          :tabindex="tabIndexOf(w, i)"
          :class="['item', { selected: selectedId === w.id }]"
          :data-window-id="w.id"
          :title="`${w.title || t('无标题')} — ${w.appName}`"
          @click="onClick(w)"
          @keydown="onKey($event, i, w)"
        >
          <span class="thumb">
            <img v-if="thumbUrl(w)" :src="thumbUrl(w) as string" alt="" draggable="false" />
            <UiIcon v-else name="app-window" :size="16" />
          </span>
          <span class="info">
            <span class="wtitle ellipsis">{{ w.title || t('无标题') }}</span>
            <span class="wapp">{{ w.appName }}</span>
          </span>
          <UiIcon v-if="selectedId === w.id" class="check" name="check" :size="16" />
        </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.panel {
  width: 724px;
  padding: 12px;
  background: var(--bg-surface);
  border: 1px solid var(--overlay-border);
  border-radius: var(--radius-2xl);
  box-shadow: var(--shadow-popover);
  transform-origin: bottom center;
}
.panel.scrollable {
  padding: 12px 6px 12px 12px;
}
.scroll.limited {
  max-height: 200px;
  overflow-y: auto;
  padding-right: 6px;
  scrollbar-width: thin;
  scrollbar-color: var(--border-strong) transparent;
}
.scroll.limited::-webkit-scrollbar {
  width: 6px;
}
.scroll.limited::-webkit-scrollbar-track {
  background: transparent;
}
.scroll.limited::-webkit-scrollbar-thumb {
  background-color: var(--border-strong);
  border-radius: 999px;
}
.panel.vertical {
  width: 368px;
  box-shadow:
    0 4px 12px rgba(15, 23, 42, 0.14),
    0 1px 3px rgba(15, 23, 42, 0.06);
  transform-origin: var(--origin, right center);
}
@media (prefers-color-scheme: dark) {
  .panel.vertical {
    box-shadow:
      0 4px 12px rgba(0, 0, 0, 0.36),
      0 1px 3px rgba(0, 0, 0, 0.2);
  }
}
.panel.vertical .scroll.limited {
  max-height: 416px;
}
.panel.vertical .grid {
  grid-template-columns: minmax(0, 1fr);
}
.grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 8px;
}
.item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  min-height: 68px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid transparent;
  border-radius: var(--radius-lg);
  background: var(--bg-subtle);
  text-align: left;
  cursor: default;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out,
    transform 150ms ease-out;
}
.item:hover:not(.selected) {
  background: var(--bg-muted);
  border-color: var(--border-strong);
}
.item:active {
  transform: scale(0.99);
}
.item.selected {
  background: var(--accent-soft);
  border-color: var(--accent-border);
}
.item.selected:hover {
  border-color: var(--accent);
}
.item:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.thumb {
  width: 76px;
  height: 50px;
  flex-shrink: 0;
  border-radius: 6px;
  border: 1px solid var(--overlay-border);
  overflow: hidden;
  background: var(--bg-muted);
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
}
.thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.wtitle {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.wapp {
  font-size: 11px;
  line-height: 1.35;
  color: var(--text-secondary);
  word-break: break-word;
}
.selected .wtitle {
  color: var(--accent-ink);
}
.selected .wapp {
  color: var(--accent-text);
}
.check {
  color: var(--accent-icon);
  flex-shrink: 0;
}
.empty {
  margin: 0;
  height: 112px;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  text-align: center;
}
</style>
