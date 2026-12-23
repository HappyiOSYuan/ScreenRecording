<script setup lang="ts">
// 缩放轨上的一个片段（handoff §3.5）：自动（虚线）/ 手动（实心）/ 悬停 / 选中 / 拖动中。
// 文字只在渲染宽度 ≥ 44px 时显示；更窄的片段靠 ZoomTrack 里的浮标说明，所以块内永远不会有被截断的文字。
import { t } from '../../i18n'
import { computed } from 'vue'
import type { ZoomRegion } from '@core/types'
import { showsLabel } from './timelineMath'

const props = defineProps<{
  zoom: ZoomRegion
  left: number
  width: number
  selected: boolean
  hovered: boolean
  dragging: boolean
}>()
const emit = defineEmits<{
  down: [e: PointerEvent, mode: 'move' | 'start' | 'end']
  enter: []
  leave: []
  activate: []
}>()

const label = computed(() => `${props.zoom.scale.toFixed(1)}×`)
/** 边缘热区宽度：6px，窄片段缩到宽度的 1/3，保证中间还能整体拖动 */
const edge = computed(() => Math.max(3, Math.min(6, props.width / 3)))

function onDown(e: PointerEvent): void {
  const t = e.target as HTMLElement
  const mode = t.dataset['edge'] === 'start' ? 'start' : t.dataset['edge'] === 'end' ? 'end' : 'move'
  emit('down', e, mode)
}
function onKey(e: KeyboardEvent): void {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault()
    e.stopPropagation()
    emit('activate')
  }
}
</script>

<template>
  <div
    role="button"
    tabindex="0"
    :class="[
      'zoom-block',
      zoom.origin === 'manual' ? 'manual' : 'auto',
      { selected, hovered, dragging }
    ]"
    :style="{ left: `${left}px`, width: `${width}px` }"
    :data-zoom-id="zoom.id"
    :data-origin="zoom.origin"
    :aria-label="t('缩放片段 {label}，{origin}', { label, origin: zoom.origin === 'manual' ? t('手动修改') : t('自动生成') })"
    :aria-pressed="selected"
    @pointerdown="onDown"
    @pointerenter="emit('enter')"
    @pointerleave="emit('leave')"
    @keydown="onKey"
  >
    <span class="edge edge-l" data-edge="start" :style="{ width: `${edge}px` }" />
    <span v-if="selected" class="grip grip-l" />
    <span v-if="showsLabel(width)" class="label mono" data-zoom-label>{{ label }}</span>
    <span v-if="selected" class="grip grip-r" />
    <span class="edge edge-r" data-edge="end" :style="{ width: `${edge}px` }" />
  </div>
</template>

<style scoped>
.zoom-block {
  position: absolute;
  top: 5px;
  bottom: 5px;
  z-index: 5;
  border-radius: var(--radius-sm);
  border: 1.5px solid transparent;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
  cursor: grab;
  transition:
    box-shadow 150ms ease-out,
    background-color 150ms ease-out,
    border-color 150ms ease-out;
}
.auto {
  background: var(--accent-soft);
  border: 1.5px dashed #818cf8;
  color: var(--accent-ink);
}
.auto.hovered,
.auto.dragging {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent-soft) 88%, var(--accent));
}
.manual {
  background: var(--accent);
  border: 1.5px solid #3730a3;
  color: #fff;
}
.manual.hovered,
.manual.dragging {
  background: var(--accent-hover);
}
@media (prefers-color-scheme: dark) {
  .manual {
    border-color: #818cf8;
  }
}
.selected {
  z-index: 6;
  box-shadow:
    0 0 0 2px var(--bg-surface),
    0 0 0 4px var(--focus-ring);
}
.dragging {
  z-index: 8;
  cursor: grabbing;
  box-shadow:
    0 0 0 2px var(--bg-surface),
    0 0 0 4px var(--focus-ring),
    0 6px 14px rgba(15, 23, 42, 0.25);
}
.label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-align: center;
  pointer-events: none;
}
.edge {
  position: absolute;
  top: 0;
  bottom: 0;
  cursor: ew-resize;
}
.edge-l {
  left: 0;
}
.edge-r {
  right: 0;
}
.grip {
  position: absolute;
  top: 4px;
  bottom: 4px;
  width: 3px;
  border-radius: 2px;
  background: rgba(255, 255, 255, 0.92);
  pointer-events: none;
}
.grip-l {
  left: 2px;
}
.grip-r {
  right: 2px;
}
/* 选中时左右各留出手柄的位置，文字区仍 ≥ 29px */
.selected .label {
  margin: 0 5px;
}
</style>
