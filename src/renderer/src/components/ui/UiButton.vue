<script setup lang="ts">
// 按钮。variant：primary（靛蓝）/ secondary（描边）。
// size：md（30px，常规）/ sm（28px）。
withDefaults(
  defineProps<{
    variant?: 'primary' | 'secondary'
    size?: 'sm' | 'md'
    disabled?: boolean
  }>(),
  { variant: 'secondary', size: 'md', disabled: false }
)
</script>

<template>
  <button
    type="button"
    :disabled="disabled"
    :class="['ui-btn', `v-${variant}`, `s-${size}`]"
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

.v-primary {
  background: var(--accent);
  color: #fff;
}
.v-primary:hover:not(:disabled) {
  background: var(--accent-hover);
}
.v-secondary {
  background: var(--bg-surface);
  border-color: var(--border-strong);
  color: var(--text-primary);
}
.v-secondary:hover:not(:disabled) {
  background: var(--bg-muted);
}

.ui-btn:disabled {
  background: var(--disabled-bg);
  border-color: var(--border-strong);
  color: var(--disabled-text);
}
</style>
