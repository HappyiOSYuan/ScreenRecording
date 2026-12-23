<script setup lang="ts">
// 缩放轨：片段排布、选中、拖动（整体移动 / 拉两端）、窄片段浮标。
// 拖动过程只改本地 draft，松手才 emit('commit') 写入工程（自动保存因此只触发一次）。
import { t } from '../../i18n'
import { computed, onBeforeUnmount, ref } from 'vue'
import type { ZoomRegion } from '@core/types'
import { formatClock } from '../../editor/playback'
import { MIN_ZOOM_SECONDS } from '../../stores/editor'
import UiIcon from '../ui/UiIcon.vue'
import ZoomBlock from './ZoomBlock.vue'
import {
  clamp,
  clampMove,
  clampResizeEnd,
  clampResizeStart,
  layoutBlocks,
  pxPerSecond,
  showsLabel,
  zoomBounds,
  type Span,
  type Viewport
} from './timelineMath'

const props = defineProps<{
  vp: Viewport
  zooms: ZoomRegion[]
  selectedId: string | null
  trim: Span
}>()
const emit = defineEmits<{
  select: [id: string | null]
  commit: [id: string, start: number, end: number]
  scrub: [e: PointerEvent]
}>()

const plane = ref<HTMLElement | null>(null)
const hoverId = ref<string | null>(null)
const draft = ref<{ id: string; start: number; end: number; mode: 'move' | 'start' | 'end' } | null>(null)
let cleanup: (() => void) | null = null

const sorted = computed(() => [...props.zooms].sort((a, b) => a.start - b.start))
/** 显示用：把拖动中的 draft 套到对应片段上 */
const shown = computed<ZoomRegion[]>(() =>
  sorted.value.map((z) => (draft.value && draft.value.id === z.id ? { ...z, start: draft.value.start, end: draft.value.end } : z))
)
const rects = computed(() => layoutBlocks(shown.value, props.vp))
const rectById = computed(() => new Map(rects.value.map((r) => [r.id, r])))

function onBlockDown(e: PointerEvent, z: ZoomRegion, mode: 'move' | 'start' | 'end'): void {
  if (e.button !== 0) return
  emit('select', z.id)
  const pps = pxPerSecond(props.vp)
  if (pps <= 0) return
  const startX = e.clientX
  const orig = { start: z.start, end: z.end }
  const bounds = zoomBounds(sorted.value, z.id, props.trim)
  let moved = false
  const prevCursor = document.body.style.cursor
  const onMove = (ev: PointerEvent): void => {
    const dx = ev.clientX - startX
    if (!moved && Math.abs(dx) < 3) return
    if (!moved) document.body.style.cursor = mode === 'move' ? 'grabbing' : 'ew-resize'
    moved = true
    const dt = dx / pps
    const span =
      mode === 'move'
        ? clampMove(orig, dt, bounds)
        : mode === 'start'
          ? clampResizeStart(orig, orig.start + dt, bounds, MIN_ZOOM_SECONDS)
          : clampResizeEnd(orig, orig.end + dt, bounds, MIN_ZOOM_SECONDS)
    draft.value = { id: z.id, mode, ...span }
  }
  const finish = (commit: boolean): void => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    document.body.style.cursor = prevCursor
    cleanup = null
    const d = draft.value
    draft.value = null
    if (commit && d && (Math.abs(d.start - orig.start) > 1e-6 || Math.abs(d.end - orig.end) > 1e-6)) {
      emit('commit', d.id, d.start, d.end)
    }
  }
  const onUp = (): void => finish(true)
  const onCancel = (): void => finish(false)
  window.addEventListener('pointermove', onMove)
  window.addEventListener('pointerup', onUp)
  window.addEventListener('pointercancel', onCancel)
  cleanup = () => finish(false)
}

onBeforeUnmount(() => cleanup?.())

function onLaneDown(e: PointerEvent): void {
  if (e.button !== 0) return
  emit('select', null)
  emit('scrub', e)
}

// ---- 浮标 ----
const fmt = (s: ZoomRegion): string => `${s.scale.toFixed(1)}× ${(s.end - s.start).toFixed(1)}s`

interface Badge {
  text: string
  center: number
  dragging: boolean
}
const badge = computed<Badge | null>(() => {
  const d = draft.value
  const id = d?.id ?? props.selectedId ?? hoverId.value
  if (!id) return null
  const z = shown.value.find((x) => x.id === id)
  const r = rectById.value.get(id)
  if (!z || !r) return null
  if (d) return { text: `${formatClock(z.start)} – ${formatClock(z.end)}`, center: r.left + r.width / 2, dragging: true }
  if (showsLabel(r.width)) return null // 宽片段块内已有文字
  return { text: fmt(z), center: r.left + r.width / 2, dragging: false }
})
/** 浮标大致宽度（用来把它夹在轨道内；等宽 11px 字 ≈ 6.7px/字 + 16px 内边距） */
const badgeStyle = computed(() => {
  const b = badge.value
  if (!b) return {}
  const w = b.text.length * 6.7 + 16
  const c = clamp(b.center, w / 2, Math.max(w / 2, props.vp.width - w / 2))
  return { left: `${63 + c}px` }
})
</script>

<template>
  <div class="tl-track-row zoom-track" data-testid="zoom-track">
    <div class="tl-track-label"><UiIcon name="zoom-in" :size="13" /><span>{{ t('缩放') }}</span></div>
    <div class="lane" @pointerdown.self="onLaneDown">
      <div ref="plane" class="plane" @pointerdown.self="onLaneDown">
        <ZoomBlock
          v-for="z in shown"
          :key="z.id"
          :zoom="z"
          :left="rectById.get(z.id)?.left ?? 0"
          :width="rectById.get(z.id)?.width ?? 0"
          :selected="selectedId === z.id"
          :hovered="hoverId === z.id"
          :dragging="draft?.id === z.id"
          @down="(e, mode) => onBlockDown(e, z, mode)"
          @enter="hoverId = z.id"
          @leave="hoverId === z.id && (hoverId = null)"
          @activate="emit('select', z.id)"
        />
      </div>
    </div>
    <div v-if="badge" class="badge mono" data-testid="zoom-badge" :style="badgeStyle">{{ badge.text }}</div>
  </div>
</template>

<style scoped>
.zoom-track {
  position: relative;
}
.lane {
  position: relative;
  flex: 1;
  min-width: 0;
  height: var(--zoom-lane-h);
  border-radius: var(--radius-md);
  background: var(--bg-muted);
  border: 1px solid var(--border-default);
  overflow: hidden;
}
.plane {
  position: absolute;
  inset: 0;
}
.badge {
  position: absolute;
  bottom: calc(100% + 1px);
  transform: translateX(-50%);
  background: #0f172a;
  color: #fff;
  font-size: 11px;
  font-weight: 600;
  line-height: 1.35;
  padding: 3px 8px;
  border-radius: var(--radius-sm);
  box-shadow: 0 6px 16px rgba(15, 23, 42, 0.24);
  white-space: nowrap;
  z-index: 12;
  pointer-events: none;
  animation: badge-in 150ms ease-out;
}
.badge::after {
  content: '';
  position: absolute;
  top: 100%;
  left: 50%;
  transform: translateX(-50%);
  border: 4px solid transparent;
  border-top-color: #0f172a;
}
@keyframes badge-in {
  from {
    opacity: 0;
    margin-bottom: -4px;
  }
  to {
    opacity: 1;
    margin-bottom: 0;
  }
}
@media (prefers-color-scheme: dark) {
  .badge {
    border: 1px solid rgba(248, 250, 252, 0.22);
  }
}
</style>
