<script setup lang="ts">
// 横排长条（方向一）：关闭 | 整个屏幕 / 选择窗口 | 麦克风 | [计时] 开始录制。
// 录制中同一条长条原地变形：「开始录制」变「停止」（同一个 104×36 按钮），左侧加固定 88px 的计时区，其余控件禁用。
// 高 52，Tab 顺序即 DOM 顺序；← → 在两个录制对象之间切换。
import { computed } from 'vue'
import UiIcon from '../ui/UiIcon.vue'
import UiSwitch from '../ui/UiSwitch.vue'

const props = defineProps<{
  phase: 'idle' | 'recording' | 'stopping'
  seconds: number
  source: 'display' | 'window'
  micName: string
  /** 已选窗口的 App 名；为空时按钮显示「选择窗口」 */
  windowLabel?: string
  micDisabled: boolean
  canStart: boolean
  screenMissing: boolean
  degraded: boolean
}>()
const mic = defineModel<boolean>('mic', { required: true })
const emit = defineEmits<{ close: []; choose: [source: 'display' | 'window']; start: []; stop: [] }>()

/** 录制中 / 停止中：除「停止」外的控件全部禁用 */
const locked = computed(() => props.phase !== 'idle')

/** 00:42；满一小时 1:02:15 */
const timeText = computed(() => {
  const s = Math.max(0, Math.floor(props.seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const two = (n: number): string => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${two(m)}:${two(sec)}`
})

function onPrimary(): void {
  if (props.phase === 'idle') emit('start')
  else if (props.phase === 'recording') emit('stop')
}

function onModeKey(e: KeyboardEvent, current: 'display' | 'window'): void {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
  e.preventDefault()
  const next = current === 'display' ? 'window' : 'display'
  emit('choose', next)
  const target = (e.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>(`#source-${next}`)
  target?.focus()
}
</script>

<template>
  <section id="hud-card" class="bar" aria-label="新建录屏" tabindex="-1">
    <button type="button" class="close" aria-label="关闭" :disabled="locked" @click="emit('close')">
      <UiIcon name="x" :size="16" />
    </button>
    <span class="divider" />

    <div class="modes" role="radiogroup" aria-label="录制对象">
      <button
        id="source-display"
        type="button"
        role="radio"
        :disabled="locked"
        :aria-checked="source === 'display'"
        :class="['mode', { active: source === 'display' }]"
        @click="emit('choose', 'display')"
        @keydown="onModeKey($event, 'display')"
      >
        <UiIcon name="monitor" :size="16" />
        <span>整个屏幕</span>
      </button>
      <button
        id="source-window"
        type="button"
        role="radio"
        :disabled="locked"
        :aria-checked="source === 'window'"
        :aria-disabled="degraded || undefined"
        :class="['mode', { active: source === 'window' }]"
        @click="emit('choose', 'window')"
        @keydown="onModeKey($event, 'window')"
      >
        <UiIcon name="app-window" :size="16" />
        <span id="source-window-label" class="mode-label" :title="windowLabel || undefined">{{ windowLabel || '选择窗口' }}</span>
      </button>
    </div>
    <span class="divider" />

    <div :class="['mic', { locked }]">
      <span :class="['mic-icon', { off: !mic || micDisabled }]">
        <UiIcon :name="mic && !micDisabled ? 'mic' : 'mic-off'" :size="16" />
      </span>
      <span id="mic-name" :class="['mic-name', { off: !mic || micDisabled }]" :title="micName">{{ micName }}</span>
      <UiSwitch id="mic-switch" v-model="mic" label="麦克风" :disabled="micDisabled || locked" />
    </div>
    <span class="divider" />

    <div v-if="locked" class="timer-slot" :data-stopping="phase === 'stopping' || undefined">
      <span class="live-dot" />
      <span id="timer" class="timer mono">{{ timeText }}</span>
    </div>

    <button
      :id="locked ? 'stop-btn' : 'record-btn'"
      type="button"
      :class="['record', { blocked: screenMissing && !locked, live: locked, stopping: phase === 'stopping' }]"
      :disabled="phase === 'stopping' || (phase === 'idle' && !canStart)"
      :aria-disabled="(screenMissing && !locked) || undefined"
      @click="onPrimary"
    >
      <span :key="phase" class="content">
        <UiIcon v-if="phase === 'stopping'" name="loader-circle" :size="14" spin />
        <UiIcon v-else-if="phase === 'recording'" name="square" :size="12" class="sq" />
        <span v-else class="badge"><span class="core" /></span>
        <span>{{ phase === 'stopping' ? '停止中' : phase === 'recording' ? '停止' : '开始录制' }}</span>
      </span>
    </button>
  </section>
</template>

<style scoped>
.bar {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  height: 52px;
  padding: 8px 10px;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-2xl);
  box-shadow: var(--shadow-popover);
  white-space: nowrap;
  outline: none;
  animation: bar-in 200ms var(--ease-out);
}
.divider {
  width: 1px;
  height: 24px;
  background: var(--border-default);
  flex-shrink: 0;
}
button {
  cursor: default;
}
button:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.close {
  width: 32px;
  height: 32px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-md);
  background: transparent;
  color: var(--text-secondary);
  transition:
    background-color 150ms ease-out,
    color 150ms ease-out,
    transform 150ms ease-out;
}
.close:hover:not(:disabled) {
  background: var(--bg-muted);
  color: var(--text-primary);
}
.close:active:not(:disabled) {
  background: var(--bg-hover);
  transform: scale(0.96);
}
.modes {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.mode {
  height: 36px;
  padding: 0 12px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  border: 1.5px solid var(--border-default);
  border-radius: var(--radius-lg);
  background: var(--bg-subtle);
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out,
    color 150ms ease-out,
    transform 150ms ease-out;
}
.mode-label {
  /* 原「选择窗口」文字约 48px，按钮最宽不超过原宽 + 60px；过长显示「开头…」 */
  max-width: 108px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.mode:hover:not(.active):not(:disabled) {
  background: var(--bg-muted);
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.mode:active:not(:disabled) {
  transform: scale(0.98);
}
.mode.active {
  background: var(--accent-soft);
  border-color: var(--accent);
  color: var(--accent-ink);
  font-weight: 600;
}
.mode.active :deep(.ui-icon) {
  color: var(--accent-icon);
}
.mode[aria-disabled='true'] {
  opacity: 0.45;
}
.mic {
  height: 36px;
  padding: 0 10px;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  background: var(--bg-subtle);
}
.mic-icon {
  display: inline-flex;
  color: var(--accent-icon);
}
.mic-icon.off {
  color: var(--text-secondary);
}
.mic-name {
  max-width: 146px;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-primary);
}
.mic-name.off {
  color: var(--text-secondary);
}
.record {
  width: 104px;
  height: 36px;
  padding: 0 12px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 0;
  border-radius: var(--radius-lg);
  background: var(--record-red);
  color: #fff;
  font-size: 13px;
  font-weight: 600;
  transition:
    background-color 150ms ease-out,
    transform 150ms ease-out;
}
.record:hover:not(:disabled):not(.blocked) {
  background: var(--record-red-hover);
}
.record:active:not(:disabled) {
  transform: scale(0.98);
}
.content {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  animation: content-in 180ms var(--ease-out);
}
.sq {
  fill: currentColor;
}
.close:disabled,
.mode:disabled {
  cursor: not-allowed;
}
.close:disabled {
  background: var(--bg-muted);
  color: var(--switch-off);
}
.mode:disabled {
  background: var(--bg-subtle);
  border-color: var(--border-default);
  color: var(--text-secondary);
}
.mode.active:disabled {
  background: var(--disabled-bg);
  border-color: var(--switch-off);
  color: var(--text-secondary);
}
.mode.active:disabled :deep(.ui-icon) {
  color: var(--text-secondary);
}
.mic.locked {
  cursor: not-allowed;
}
.mic.locked .mic-icon,
.mic.locked .mic-name {
  color: var(--text-secondary);
}
.timer-slot {
  width: 88px;
  height: 36px;
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  animation: timer-in 180ms var(--ease-out);
}
.live-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--record-red);
  flex-shrink: 0;
  transition: background-color 150ms ease-out;
}
.timer {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
  font-variant-numeric: tabular-nums;
  transition: color 150ms ease-out;
}
.timer-slot[data-stopping] .live-dot {
  background: var(--switch-off);
}
.timer-slot[data-stopping] .timer {
  color: var(--text-secondary);
}
.record.stopping {
  box-shadow: inset 0 0 0 1px var(--border-default);
}
.badge {
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background: #fff;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.core {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--record-red);
}
.record:disabled,
.record.blocked {
  background: var(--disabled-bg);
  color: var(--disabled-text);
  transform: none;
}
.record:disabled {
  cursor: not-allowed;
}
.record:disabled .badge,
.record.blocked .badge {
  background: var(--bg-subtle);
}
.record:disabled .core,
.record.blocked .core {
  background: var(--switch-off);
}
.record.blocked:hover {
  background: var(--border-strong);
}

@keyframes content-in {
  from {
    opacity: 0;
    transform: scale(0.94);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes timer-in {
  from {
    opacity: 0;
    transform: translateX(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes bar-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .bar {
    animation: bar-fade 80ms linear;
  }
  .content {
    animation: bar-fade 80ms linear;
  }
  .timer-slot {
    animation: bar-fade 80ms linear;
  }
  .record :deep(.ui-icon-spin) {
    animation: none;
  }
  .close:active,
  .mode:active,
  .record:active:not(:disabled) {
    transform: none;
  }
  @keyframes bar-fade {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
}
</style>
