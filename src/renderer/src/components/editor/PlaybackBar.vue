<script setup lang="ts">
// 播放条：圆形主色播放/暂停钮 + 当前时间 / 总时长（相对裁剪起点）。
import { t } from '../../i18n'
import { computed } from 'vue'
import { formatClock } from '../../editor/playback'
import { useEditorStore } from '../../stores/editor'
import UiIcon from '../ui/UiIcon.vue'

defineProps<{ compact?: boolean }>()
const store = useEditorStore()
const current = computed(() => formatClock(store.relativeTime))
const total = computed(() => formatClock(store.trimDuration))
</script>

<template>
  <div class="transport">
    <button
      id="play-btn"
      type="button"
      :class="['play-btn', { small: compact }]"
      :aria-label="store.playing ? t('暂停') : t('播放')"
      @click="store.toggle()"
    >
      <UiIcon :name="store.playing ? 'pause' : 'play'" :size="13" />
    </button>
    <span id="time-current" class="cur mono">{{ current }}</span>
    <span id="time-total" class="sep mono">/ {{ total }}</span>
  </div>
</template>

<style scoped>
.transport {
  display: flex;
  align-items: center;
  gap: 9px;
}
.play-btn {
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 50%;
  background: var(--accent);
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: default;
  transition: background-color 150ms ease-out;
}
.play-btn:hover {
  background: var(--accent-hover);
}
.play-btn.small {
  width: 24px;
  height: 24px;
}
.cur {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.sep {
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
