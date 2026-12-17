<script setup lang="ts">
// 按钮。variant：primary（靛蓝）/ secondary（描边）/ record（录制红）/ ghost（图标按钮）。
// size：md（30px，常规）/ lg（38px，开始录制）/ sm（28px）/ icon（24×24）。
withDefaults(
  defineProps<{
    variant?: 'primary' | 'secondary' | 'record' | 'ghost'
    size?: 'sm' | 'md' | 'lg' | 'icon'
    disabled?: boolean
    /** 看起来禁用（aria-disabled），但仍可点击——用来给禁用状态留一个入口 */
    looksDisabled?: boolean
    block?: boolean
    type?: 'button' | 'submit'
  }>(),
  { variant: 'secondary', size: 'md', disabled: false, looksDisabled: false, block: false, type: 'button' }
)
</script>

<template>
  <button
    :type="type"
    :disabled="disabled"
    :aria-disabled="looksDisabled || undefined"
    :class="['ui-btn', `v-${variant}`, `s-${size}`, { block, 'looks-disabled': looksDisabled }]"
  >
    <slot />
  </button>
</template>

<style scoped>
.ui-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  white-space: nowrap;
  border: 1px solid transparent;
  cursor: default;
  font-size: 12px;
  font-weight: 500;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out,
    color 150ms ease-out,
    transform 150ms ease-out;
}
.block {
  display: flex;
  width: 100%;
}
.s-md {
  height: 30px;
  padding: 0 14px;
  border-radius: var(--radius-md);
}
.s-sm {
  height: 28px;
  padding: 0 11px;
  border-radius: 7px;
}
.s-lg {
  height: 38px;
  padding: 0 14px;
  border-radius: var(--radius-lg);
  font-size: 13px;
  font-weight: 600;
}
.s-icon {
  width: 24px;
  height: 24px;
  padding: 0;
  border-radius: var(--radius-sm);
}

.v-primary {
  background: var(--accent);
  color: #fff;
}
.v-primary:hover:not(:disabled):not(.looks-disabled) {
  background: var(--accent-hover);
}
.v-secondary {
  background: var(--bg-surface);
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.v-secondary:hover:not(:disabled):not(.looks-disabled) {
  background: var(--bg-muted);
}
.v-record {
  background: var(--record-red);
  color: #fff;
}
.v-record:hover:not(:disabled):not(.looks-disabled) {
  background: var(--record-red-hover);
}
.v-record:active:not(:disabled):not(.looks-disabled) {
  transform: scale(0.98);
}
.v-ghost {
  background: transparent;
  color: var(--text-secondary);
}
.v-ghost:hover:not(:disabled) {
  background: var(--bg-muted);
}

.ui-btn:disabled,
.ui-btn.looks-disabled {
  background: var(--disabled-bg);
  border-color: var(--border-strong);
  color: var(--disabled-text);
}
</style>
