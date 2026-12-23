<script setup lang="ts">
// 视频裁剪轨（handoff §3.4 / §3.7）：有效区间 + 两端手柄，区间外是暗区。
// 拖动手柄时只改本地 draft，并通知预览跳到当前裁剪点；松手才 emit('commit')。
import { t } from '../../i18n'
import { computed, onBeforeUnmount, ref } from 'vue'
import { formatClock } from '../../editor/playback'
import { MIN_TRIM_SECONDS } from '../../stores/editor'
import UiIcon from '../ui/UiIcon.vue'
import {
  clamp,
  clampTrimEnd,
  clampTrimStart,
  pxPerSecond,
  timeToX,
  type Span,
  type Viewport
} from './timelineMath'

const props = defineProps<{ vp: Viewport; trim: Span }>()
const emit = defineEmits<{
  preview: [t: number]
  commit: [start: number, end: number]
  scrub: [e: PointerEvent]
}>()

const plane = ref<HTMLElement | null>(null)
const draft = ref<(Span & { edge: 'start' | 'end' }) | null>(null)
let cleanup: (() => void) | null = null

const shown = computed<Span>(() => (draft.value ? { start: draft.value.start, end: draft.value.end } : props.trim))
const left = computed(() => timeToX(shown.value.start, props.vp))
const right = computed(() => timeToX(shown.value.end, props.vp))
const leftDim = computed(() => clamp(left.value, 0, props.vp.width))
const rightDim = computed(() => clamp(props.vp.width - right.value, 0, props.vp.width))

function onHandleDown(e: PointerEvent, edge: 'start' | 'end'): void {
  if (e.button !== 0) return
  e.stopPropagation()
  const el = plane.value
  if (!el) return
  const pps = pxPerSecond(props.vp)
  if (pps <= 0) return
  const origin = { ...props.trim }
  const startX = e.clientX
  const prevCursor = document.body.style.cursor
  document.body.style.cursor = 'ew-resize'
  const apply = (clientX: number): void => {
    const t = (edge === 'start' ? origin.start : origin.end) + (clientX - startX) / pps
    const span =
      edge === 'start'
        ? clampTrimStart(t, origin, MIN_TRIM_SECONDS)
        : clampTrimEnd(t, origin, props.vp.duration, MIN_TRIM_SECONDS)
    draft.value = { ...span, edge }
    emit('preview', edge === 'start' ? span.start : span.end)
  }
  const onMove = (ev: PointerEvent): void => apply(ev.clientX)
  const finish = (commit: boolean): void => {
    window.removeEventListener('pointermove', onMove)
    window.removeEventListener('pointerup', onUp)
    window.removeEventListener('pointercancel', onCancel)
    document.body.style.cursor = prevCursor
    cleanup = null
    const d = draft.value
    draft.value = null
    if (commit && d && (Math.abs(d.start - origin.start) > 1e-6 || Math.abs(d.end - origin.end) > 1e-6)) {
      emit('commit', d.start, d.end)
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

/** 键盘微调：←/→ 0.1s，Shift 1s */
function onHandleKey(e: KeyboardEvent, edge: 'start' | 'end'): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  const d = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1)
  const span =
    edge === 'start'
      ? clampTrimStart(props.trim.start + d, props.trim, MIN_TRIM_SECONDS)
      : clampTrimEnd(props.trim.end + d, props.trim, props.vp.duration, MIN_TRIM_SECONDS)
  if (span.start !== props.trim.start || span.end !== props.trim.end) emit('commit', span.start, span.end)
}

// 拖动中显示精确时刻
const tip = computed(() => {
  const d = draft.value
  if (!d) return null
  const t = d.edge === 'start' ? d.start : d.end
  return { text: formatClock(t), x: clamp(timeToX(t, props.vp), 24, Math.max(24, props.vp.width - 24)) }
})

// 手柄的当前值（辅助技术）
const startNow = computed(() => formatClock(shown.value.start))
const endNow = computed(() => formatClock(shown.value.end))
</script>

<template>
  <div class="tl-track-row video-track" data-testid="video-track">
    <div class="tl-track-label"><UiIcon name="scissors" :size="13" /><span>{{ t('视频') }}</span></div>
    <div class="lane" @pointerdown.self="emit('scrub', $event)">
      <div ref="plane" class="plane" @pointerdown.self="emit('scrub', $event)">
        <div class="dim dim-l" :style="{ width: `${leftDim}px` }" />
        <div class="dim dim-r" :style="{ width: `${rightDim}px` }" />
        <div
          class="active"
          data-testid="trim-active"
          :style="{ left: `${left}px`, width: `${Math.max(0, right - left)}px` }"
          @pointerdown.self="emit('scrub', $event)"
        >
          <div
            class="handle"
            role="slider"
            tabindex="0"
            :aria-label="t('裁剪起点')"
            :aria-valuetext="startNow"
            data-testid="trim-handle-start"
            @pointerdown="onHandleDown($event, 'start')"
            @keydown="onHandleKey($event, 'start')"
          />
          <div class="frames" @pointerdown="emit('scrub', $event)">
            <span v-for="i in 10" :key="i" class="cell" />
          </div>
          <div
            class="handle"
            role="slider"
            tabindex="0"
            :aria-label="t('裁剪终点')"
            :aria-valuetext="endNow"
            data-testid="trim-handle-end"
            @pointerdown="onHandleDown($event, 'end')"
            @keydown="onHandleKey($event, 'end')"
          />
        </div>
      </div>
    </div>
    <div v-if="tip" class="tip mono" data-testid="trim-tip" :style="{ left: `${63 + tip.x}px` }">{{ tip.text }}</div>
  </div>
</template>

<style scoped>
.video-track {
  position: relative;
}
.lane {
  position: relative;
  flex: 1;
  min-width: 0;
  height: var(--video-lane-h);
  border-radius: var(--radius-md);
  background: var(--bg-muted);
  border: 1px solid var(--border-default);
  overflow: hidden;
}
.plane {
  position: absolute;
  inset: 0;
}
.dim {
  position: absolute;
  top: 0;
  bottom: 0;
  background: rgba(15, 23, 42, 0.14);
  pointer-events: none;
}
.dim-l {
  left: 0;
}
.dim-r {
  right: 0;
}
.active {
  position: absolute;
  top: 2px;
  bottom: 2px;
  border-radius: 6px;
  border: 2px solid #475569;
  background: #e2e8f0;
  display: flex;
  align-items: center;
  justify-content: space-between;
  overflow: hidden;
}
.handle {
  position: relative;
  z-index: 6;
  width: 10px;
  height: 100%;
  background: #475569;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: ew-resize;
  transition: background-color 150ms ease-out;
}
.handle::after {
  content: '';
  width: 2px;
  height: 14px;
  border-radius: 2px;
  background: #fff;
}
.handle:hover {
  background: var(--accent);
}
.frames {
  flex: 1;
  height: 100%;
  min-width: 0;
  display: grid;
  grid-template-columns: repeat(10, 1fr);
  gap: 2px;
  padding: 3px;
}
.cell {
  background: #fff;
  border-radius: 2px;
  opacity: 0.78;
}
.tip {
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
}
@media (prefers-color-scheme: dark) {
  .dim {
    background: rgba(0, 0, 0, 0.44);
  }
  .active {
    border-color: #64748b;
    background: #283142;
  }
  .handle {
    background: #64748b;
  }
  .handle:hover {
    background: #818cf8;
  }
  .cell {
    background: #3b465e;
    opacity: 0.8;
  }
  .tip {
    border: 1px solid rgba(248, 250, 252, 0.22);
  }
}
</style>
