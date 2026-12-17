<script setup lang="ts">
// 滑块：轨道 4px，圆钮 14×14（悬停/拖动 16×16 + 外环）。键盘：←/→ 按步长，Home/End 到头尾。
import { computed, ref } from 'vue'

const model = defineModel<number>({ required: true })
const props = withDefaults(
  defineProps<{ min: number; max: number; step?: number; disabled?: boolean; label?: string }>(),
  { step: 1, disabled: false, label: undefined }
)

const track = ref<HTMLElement | null>(null)
const dragging = ref(false)
const ratio = computed(() => (props.max === props.min ? 0 : (model.value - props.min) / (props.max - props.min)))

function snap(v: number): number {
  const stepped = Math.round((v - props.min) / props.step) * props.step + props.min
  const digits = (String(props.step).split('.')[1] ?? '').length
  return Math.min(props.max, Math.max(props.min, Number(stepped.toFixed(digits))))
}

function setFromX(clientX: number): void {
  const r = track.value?.getBoundingClientRect()
  if (!r || r.width === 0) return
  const t = Math.min(1, Math.max(0, (clientX - r.left) / r.width))
  model.value = snap(props.min + t * (props.max - props.min))
}

function onDown(e: PointerEvent): void {
  if (props.disabled) return
  dragging.value = true
  ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  setFromX(e.clientX)
}
function onMove(e: PointerEvent): void {
  if (dragging.value) setFromX(e.clientX)
}
function onUp(): void {
  dragging.value = false
}
function onKey(e: KeyboardEvent): void {
  if (props.disabled) return
  const map: Record<string, number | undefined> = {
    ArrowRight: model.value + props.step,
    ArrowUp: model.value + props.step,
    ArrowLeft: model.value - props.step,
    ArrowDown: model.value - props.step,
    Home: props.min,
    End: props.max
  }
  const next = map[e.key]
  if (next === undefined) return
  e.preventDefault()
  model.value = snap(next)
}
</script>

<template>
  <div
    class="ui-slider"
    :class="{ dragging, disabled }"
    @pointerdown="onDown"
    @pointermove="onMove"
    @pointerup="onUp"
    @pointercancel="onUp"
  >
    <div ref="track" class="track">
      <div class="fill" :style="{ width: `${ratio * 100}%` }" />
      <div
        class="knob"
        role="slider"
        :tabindex="disabled ? -1 : 0"
        :aria-label="label"
        :aria-valuemin="min"
        :aria-valuemax="max"
        :aria-valuenow="model"
        :aria-disabled="disabled"
        :style="{ left: `${ratio * 100}%` }"
        @keydown="onKey"
      />
    </div>
  </div>
</template>

<style scoped>
.ui-slider {
  height: 20px;
  display: flex;
  align-items: center;
  cursor: default;
  touch-action: none;
}
.ui-slider.disabled {
  opacity: 0.5;
}
.track {
  position: relative;
  width: 100%;
  height: 4px;
  border-radius: var(--radius-pill);
  background: var(--slider-track);
}
.fill {
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--slider-fill);
}
.knob {
  position: absolute;
  top: 50%;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  border: 1.5px solid var(--slider-fill);
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.22);
  transform: translate(-50%, -50%);
  transition:
    width 150ms ease-out,
    height 150ms ease-out,
    box-shadow 150ms ease-out;
}
.ui-slider:hover:not(.disabled) .knob,
.dragging .knob {
  width: 16px;
  height: 16px;
  box-shadow:
    0 1px 3px rgba(15, 23, 42, 0.22),
    0 0 0 3px rgba(79, 70, 229, 0.2);
}
</style>
