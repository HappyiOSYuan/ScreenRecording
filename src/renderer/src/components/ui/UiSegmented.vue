<script setup lang="ts" generic="T extends string | number">
// 分段控件：外框 2px 内边距、圆角 7px，选中项抬起。←/→ 移动选中并聚焦。
import { ref } from 'vue'

const model = defineModel<T>({ required: true })
const props = defineProps<{ options: { value: T; label: string }[]; label?: string; disabled?: boolean }>()
const buttons = ref<HTMLButtonElement[]>([])

function move(delta: number, from: number): void {
  const n = props.options.length
  const next = (from + delta + n) % n
  model.value = props.options[next].value
  buttons.value[next]?.focus()
}
</script>

<template>
  <div class="ui-seg" :class="{ disabled }" role="radiogroup" :aria-label="label" :aria-disabled="disabled || undefined">
    <button
      v-for="(o, i) in options"
      :key="String(o.value)"
      :ref="(el) => (buttons[i] = el as HTMLButtonElement)"
      type="button"
      role="radio"
      :aria-checked="model === o.value"
      :tabindex="model === o.value ? 0 : -1"
      :disabled="disabled"
      :class="['item', { active: model === o.value }]"
      @click="model = o.value"
      @keydown.right.prevent="move(1, i)"
      @keydown.left.prevent="move(-1, i)"
    >
      {{ o.label }}
    </button>
  </div>
</template>

<style scoped>
.ui-seg {
  display: flex;
  padding: 2px;
  border-radius: 7px;
  background: var(--segmented-track);
}
.item {
  flex: 1;
  height: 24px;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  font-weight: 500;
  cursor: default;
  transition:
    background-color 150ms ease-out,
    color 150ms ease-out;
}
.item.active {
  background: var(--segmented-active);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.12);
}
.disabled {
  background: var(--disabled-bg);
}
.disabled .item {
  color: var(--disabled-text);
}
.disabled .item.active {
  background: var(--bg-subtle);
  border: 1px solid var(--border-default);
  box-shadow: none;
}
</style>
