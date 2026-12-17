<script setup lang="ts">
// 开关：34×20，滑圆 16×16；Space / Enter 切换（原生 button，role=switch）。
const model = defineModel<boolean>({ required: true })
withDefaults(defineProps<{ disabled?: boolean; label?: string }>(), { disabled: false, label: undefined })
</script>

<template>
  <button
    type="button"
    role="switch"
    :aria-checked="model"
    :aria-label="label"
    :disabled="disabled"
    :class="['ui-switch', { on: model }]"
    @click="model = !model"
  >
    <span class="dot" />
  </button>
</template>

<style scoped>
.ui-switch {
  width: 34px;
  height: 20px;
  padding: 2px;
  border: 0;
  border-radius: var(--radius-pill);
  background: var(--switch-off);
  display: inline-flex;
  align-items: center;
  flex-shrink: 0;
  cursor: default;
  transition: background-color 180ms ease-out;
}
.ui-switch:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
}
.ui-switch.on {
  background: var(--accent);
}
.ui-switch:disabled {
  opacity: 0.5;
}
.dot {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #fff;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.24);
  transition: transform 180ms ease-out;
}
.on .dot {
  transform: translateX(14px);
}
</style>
