<script setup lang="ts">
// 横排长条（方向一）：关闭 | 整个屏幕 / 选择窗口 | 麦克风 | [计时] 开始录制。
// 录制中同一条长条原地变形：「开始录制」变「停止」（同一个 104×36 按钮），左侧加固定 88px 的计时区，其余控件禁用。
// 高 52，Tab 顺序即 DOM 顺序；← → 在两个录制对象之间切换。
// 贴边竖排（方向 B「图标加短字」）：同一套控件、同一套状态，只换布局——宽 80，图标在上、11px 短字在下；
// 麦克风设备名与「关闭」的文字放进内侧悬停提示；录制中计时在「停止」正上方（红点在上、数字在下）。
import { t } from '../../i18n'
import { computed } from 'vue'
import UiIcon from '../ui/UiIcon.vue'
import UiSwitch from '../ui/UiSwitch.vue'

const props = defineProps<{
  /** 朝向：横排 / 贴左竖排 / 贴右竖排；默认横排 */
  orientation?: 'horizontal' | 'vertical-left' | 'vertical-right'
  /** 竖排时长条要反向补偿的纵向位移（窗口被夹进工作区后，长条留在原屏幕位置） */
  barShift?: number
  /** 麦克风提示胶囊正在显示：不再叠加设备名悬停提示 */
  micNoticeShown?: boolean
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
const vertical = computed(() => props.orientation === 'vertical-left' || props.orientation === 'vertical-right')
const iconMode = computed(() => (vertical.value ? 17 : 16))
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
  const keys = vertical.value ? ['ArrowUp', 'ArrowDown'] : ['ArrowLeft', 'ArrowRight']
  if (!keys.includes(e.key)) return
  e.preventDefault()
  const next = current === 'display' ? 'window' : 'display'
  emit('choose', next)
  const target = (e.currentTarget as HTMLElement).parentElement?.querySelector<HTMLElement>(`#source-${next}`)
  target?.focus()
}
</script>

<template>
  <section
    id="hud-card"
    :class="['bar', { v: vertical }, orientation === 'vertical-left' ? 'v-left' : orientation === 'vertical-right' ? 'v-right' : '']"
    :style="vertical && barShift ? { translate: `0 ${barShift}px` } : undefined"
    :aria-label="t('新建录屏')"
    tabindex="-1"
  >
    <span class="tip-anchor">
      <button type="button" class="close" :aria-label="t('关闭')" :disabled="locked" @click="emit('close')">
        <UiIcon name="x" :size="16" />
      </button>
      <span v-if="vertical" class="vtip" aria-hidden="true">{{ t('关闭') }}</span>
    </span>
    <span class="divider" />

    <div class="modes" role="radiogroup" :aria-label="t('录制对象')">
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
        <UiIcon name="monitor" :size="iconMode" />
        <span>{{ t('整个屏幕') }}</span>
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
        <UiIcon name="app-window" :size="iconMode" />
        <span id="source-window-label" class="mode-label" :title="windowLabel || undefined">{{ windowLabel || t('选择窗口') }}</span>
      </button>
    </div>
    <span class="divider" />

    <div :class="['tip-anchor', { 'no-tip': micNoticeShown }]">
      <div :class="['mic', { locked }]">
        <span :class="['mic-icon', { off: !mic || micDisabled }]">
          <UiIcon :name="mic && !micDisabled ? 'mic' : 'mic-off'" :size="16" />
        </span>
        <!-- 竖排：设备名放进内侧悬停提示（同一个元素，id 不变） -->
        <span id="mic-name" :class="['mic-name', { off: !mic || micDisabled, vtip: vertical }]" :title="vertical ? undefined : micName">{{ micName }}</span>
        <UiSwitch id="mic-switch" v-model="mic" :label="t('麦克风')" :disabled="micDisabled || locked" />
      </div>
      <!-- 竖排：未展开抽屉时，麦克风未授权提示放在麦克风组内侧 -->
      <div v-if="vertical" class="v-notice-slot"><slot name="mic-notice" /></div>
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
        <UiIcon v-if="phase === 'stopping'" name="loader-circle" :size="vertical ? 13 : 14" spin />
        <UiIcon v-else-if="phase === 'recording'" name="square" :size="12" class="sq" />
        <span v-else class="badge"><span class="core" /></span>
        <span>{{ phase === 'stopping' ? t('停止中') : phase === 'recording' ? t('停止') : t('开始录制', { ctx: 'button' }) }}</span>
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

/* ---- 竖排（方向 B）---- */
.tip-anchor {
  display: contents; /* 横排：不产生盒子 */
}
.bar.v {
  flex-direction: column;
  align-items: center;
  gap: 8px;
  width: 80px;
  height: auto;
  padding: 9px 8px; /* 含 1px 描边，整体高 323（录制中 367） */
  /* 窗口上下只留 16px：阴影收小，不被窗口边缘切掉 */
  box-shadow:
    0 4px 12px rgba(15, 23, 42, 0.14),
    0 1px 3px rgba(15, 23, 42, 0.06);
  --enter-x: 8px;
  animation: vbar-in 140ms var(--ease-out);
}
.bar.v.v-left {
  --enter-x: -8px;
}
.bar.v .divider {
  width: 40px;
  height: 1px;
}
.bar.v .tip-anchor {
  position: relative;
  display: flex;
  justify-content: center;
  align-self: stretch;
}
.bar.v .modes {
  flex-direction: column;
  gap: 6px;
}
.bar.v .mode {
  width: 64px;
  height: 52px;
  padding: 0;
  flex-direction: column;
  justify-content: center;
  gap: 4px;
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap; /* Windows 微软雅黑下「选择窗口」等短标签不折行 */
}
.bar.v .mode-label {
  max-width: 56px;
}
.bar.v .mic {
  width: 64px;
  height: 56px;
  padding: 0;
  flex-direction: column;
  justify-content: center;
  gap: 6px;
}
.bar.v .timer-slot {
  width: 64px;
  height: 38px;
  flex-direction: column;
  gap: 4px;
  margin-bottom: -2px; /* 计时与按钮的间距 6（长条其余子块间距 8） */
  animation: vtimer-in 180ms var(--ease-out);
}
.bar.v .live-dot {
  width: 7px;
  height: 7px;
}
.bar.v .timer {
  font-size: 12px;
  line-height: 1.15;
  white-space: nowrap;
}
.bar.v .record {
  width: 64px;
  height: 54px;
  padding: 0;
  font-size: 11px;
  line-height: 1.2;
  white-space: nowrap;
}
.bar.v .record.live:not(.stopping) {
  font-size: 12px;
}
.bar.v .content {
  flex-direction: column;
  gap: 5px;
}

/* 内侧悬停提示：悬停 180ms 后出现，离开立即消失；键盘聚焦同样显示 */
.vtip {
  position: absolute;
  top: 50%;
  padding: 5px 10px;
  border-radius: var(--radius-md);
  background: #0f172a;
  color: #f8fafc;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.35;
  white-space: nowrap;
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.18);
  pointer-events: none;
  z-index: 5;
  opacity: 0;
  transform: translateY(-50%) translateX(var(--tip-x, 0));
  transition:
    opacity 100ms ease-out,
    transform 100ms ease-out;
}
.bar.v-right .vtip {
  right: calc(100% + 19px); /* 距竖条外沿 10px（子块距外沿 9px） */
  --tip-x: -4px;
}
.bar.v-left .vtip {
  left: calc(100% + 19px);
  --tip-x: 4px;
}
.bar.v .tip-anchor:hover .vtip,
.bar.v .tip-anchor:has(:focus-visible) .vtip {
  opacity: 1;
  transform: translateY(-50%);
  transition:
    opacity 140ms ease-out 180ms,
    transform 140ms ease-out 180ms;
}
.bar.v .tip-anchor.no-tip .vtip {
  display: none;
}
.bar .mic .mic-name.vtip,
.bar .mic.locked .mic-name.vtip {
  max-width: 260px;
  color: #f8fafc;
}
.v-notice-slot {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  z-index: 5;
}
.bar.v-right .v-notice-slot {
  right: calc(100% + 19px);
}
.bar.v-left .v-notice-slot {
  left: calc(100% + 19px);
}
@media (prefers-color-scheme: dark) {
  .bar.v {
    box-shadow:
      0 4px 12px rgba(0, 0, 0, 0.36),
      0 1px 3px rgba(0, 0, 0, 0.2);
  }
  .vtip {
    background: #232b3a;
    color: #f8fafc;
    border: 1px solid #333e52;
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.36);
  }
}
@keyframes vbar-in {
  from {
    opacity: 0;
    transform: translateX(var(--enter-x)) scale(0.96);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@keyframes vtimer-in {
  from {
    opacity: 0;
    transform: translateY(6px);
  }
  to {
    opacity: 1;
    transform: none;
  }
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
  .bar,
  .bar.v {
    animation: bar-fade 80ms linear;
  }
  .bar.v .timer-slot {
    animation: bar-fade 80ms linear;
  }
  .vtip {
    transform: translateY(-50%) !important;
    transition: opacity 80ms linear !important;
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
