<script setup lang="ts">
// 麦克风不可用提示胶囊（画板 3）：浮在长条（或窗口面板）正上方。
import type { MicProblem } from '@shared/mic'
import { t } from '../../i18n'
import UiIcon from '../ui/UiIcon.vue'

defineProps<{ reason: MicProblem }>()
</script>

<template>
  <div class="pill" role="status">
    <UiIcon name="circle-alert" :size="14" />
    <span id="mic-note">{{
      reason === 'no-device' ? t('未检测到麦克风，本次录制不含麦克风') : t('麦克风未授权，本次录制不含麦克风')
    }}</span>
  </div>
</template>

<style scoped>
.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border-radius: var(--radius-pill);
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  color: var(--danger-text);
  font-size: 12px;
  font-weight: 500;
  box-shadow: 0 8px 20px rgba(15, 23, 42, 0.1);
  white-space: nowrap;
}
@media (prefers-color-scheme: dark) {
  .pill {
    box-shadow: 0 8px 20px rgba(0, 0, 0, 0.36);
  }
}
</style>
