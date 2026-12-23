<script setup lang="ts">
// 录制出错卡（画板 10）：宽 560，红色描边；错误正文放在浅红框里，右下角按钮。
import { t } from '../../i18n'
import { nextTick, onMounted, ref } from 'vue'
import UiButton from '../ui/UiButton.vue'
import UiIcon from '../ui/UiIcon.vue'

const props = defineProps<{ message: string; canOpenSaved: boolean; vertical?: boolean }>()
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
  <section :class="['card', { vertical }]" role="alert">
    <header class="head">
      <span class="badge"><UiIcon name="circle-alert" :size="15" /></span>
      <span class="title">{{ canOpenSaved ? t('录制已中断') : t('录制没能开始') }}</span>
    </header>
    <div id="error-message" class="msg">{{ message }}</div>
    <footer class="foot">
      <template v-if="canOpenSaved">
        <UiButton id="error-close" size="sm" @click="emit('close')">{{ t('关闭') }}</UiButton>
        <UiButton id="error-open-saved" ref="openBtn" variant="primary" size="sm" @click="emit('openSaved')">{{ t('打开已保存内容') }}</UiButton>
      </template>
      <UiButton v-else id="error-retry" ref="retryBtn" variant="primary" size="sm" @click="emit('retry')">{{ t('重试') }}</UiButton>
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
.card.vertical {
  width: 440px; /* 贴边出错卡：横向卡片，向屏幕内侧展开 */
  animation: card-in-v 200ms var(--ease-out);
  transform-origin: var(--origin, center);
  box-shadow:
    0 4px 12px rgba(15, 23, 42, 0.14),
    0 1px 3px rgba(15, 23, 42, 0.06);
}
@media (prefers-color-scheme: dark) {
  .card.vertical {
    box-shadow:
      0 4px 12px rgba(0, 0, 0, 0.36),
      0 1px 3px rgba(0, 0, 0, 0.2);
  }
}
@keyframes card-in-v {
  from {
    opacity: 0;
    transform: translateX(var(--enter-x, 8px)) scale(0.97);
  }
  to {
    opacity: 1;
    transform: none;
  }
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
  .card,
  .card.vertical {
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
