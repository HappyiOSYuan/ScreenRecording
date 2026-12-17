<script setup lang="ts">
// 录制出错卡（画板 10）：宽 560，红色描边；错误正文放在浅红框里，右下角按钮。
import { nextTick, onMounted, ref } from 'vue'
import UiButton from '../ui/UiButton.vue'
import UiIcon from '../ui/UiIcon.vue'

const props = defineProps<{ message: string; canOpenSaved: boolean }>()
const emit = defineEmits<{ close: []; openSaved: []; retry: [] }>()
const openBtn = ref<{ $el: HTMLElement } | null>(null)
const retryBtn = ref<{ $el: HTMLElement } | null>(null)

// 初始焦点：没能开始 → 「重试」；录制中断 → 「打开已保存内容」
onMounted(async () => {
  await nextTick()
  ;(props.canOpenSaved ? openBtn.value : retryBtn.value)?.$el?.focus()
})
</script>

<template>
  <section class="card" role="alert">
    <header class="head">
      <span class="badge"><UiIcon name="circle-alert" :size="15" /></span>
      <span class="title">{{ canOpenSaved ? '录制已中断' : '录制没能开始' }}</span>
    </header>
    <div id="error-message" class="msg">{{ message }}</div>
    <footer class="foot">
      <template v-if="canOpenSaved">
        <UiButton id="error-close" size="sm" @click="emit('close')">关闭</UiButton>
        <UiButton id="error-open-saved" ref="openBtn" variant="primary" size="sm" @click="emit('openSaved')">打开已保存内容</UiButton>
      </template>
      <UiButton v-else id="error-retry" ref="retryBtn" variant="primary" size="sm" @click="emit('retry')">重试</UiButton>
    </footer>
  </section>
</template>

<style scoped>
.card {
  width: 560px;
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  background: var(--bg-surface);
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-2xl);
  box-shadow: var(--shadow-popover);
  animation: card-in 200ms var(--ease-out);
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
}
.badge {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  background: var(--danger-bg);
  color: var(--danger-text);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.title {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.msg {
  padding: 9px 12px;
  border-radius: var(--radius-md);
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  color: var(--danger-text);
  font-size: 12px;
  line-height: 1.45;
  user-select: text;
}
.foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
@keyframes card-in {
  from {
    opacity: 0;
    transform: translateY(6px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .card {
    animation: card-fade 80ms linear;
  }
  @keyframes card-fade {
    from {
      opacity: 0;
    }
    to {
      opacity: 1;
    }
  }
}
</style>
