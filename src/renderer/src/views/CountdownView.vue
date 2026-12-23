<script setup lang="ts">
// 三秒倒计时（画板 3）：圆 120px，3px 靛蓝描边，大数字 50px 等宽 + 「即将开始」。主进程每秒推送一次。
import { t } from '../i18n'
import { onMounted, onUnmounted, ref } from 'vue'

const n = ref(3)
let off: (() => void) | undefined

onMounted(() => {
  off = window.api.countdown.onTick((v) => (n.value = v))
})
onUnmounted(() => off?.())
</script>

<template>
  <div id="countdown" class="stage">
    <div class="circle">
      <span :key="n" class="num mono">{{ n }}</span>
      <span class="label">{{ t('即将开始') }}</span>
    </div>
  </div>
</template>

<style scoped>
.stage {
  position: fixed;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
}
.circle {
  width: 120px;
  height: 120px;
  border-radius: 50%;
  background: var(--bg-surface);
  border: 3px solid var(--accent);
  box-shadow: var(--shadow-modal);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.num {
  font-size: 50px;
  font-weight: 600;
  line-height: 1;
  color: var(--accent-ink);
  animation: tick-in 220ms var(--ease-out);
}
.label {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-secondary);
}
@keyframes tick-in {
  from {
    opacity: 0.4;
    transform: scale(1.08);
  }
  to {
    opacity: 1;
    transform: none;
  }
}
@media (prefers-reduced-motion: reduce) {
  .num {
    animation: none;
  }
}
</style>
