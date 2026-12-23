<script setup lang="ts">
// 编辑器骨架：顶栏 + 预览舞台 + 底部双卡（左：时间轴，右：参数）。
// 窗口宽 < 1260 或高 < 780 时进入紧凑布局（handoff §6），三个插槽都会收到 compact。
import { t } from '../../i18n'
import { onBeforeUnmount, ref } from 'vue'
import UiButton from '../ui/UiButton.vue'
import UiIcon from '../ui/UiIcon.vue'

defineProps<{
  title: string
  /** 画面尺寸，如 2560×1600；加载中不传，显示占位 */
  meta?: string
  exportDisabled?: boolean
}>()
const emit = defineEmits<{ export: [] }>()

const query = window.matchMedia('(max-width: 1259.98px), (max-height: 779.98px)')
const compact = ref(query.matches)
const onChange = (e: MediaQueryListEvent): void => {
  compact.value = e.matches
}
query.addEventListener('change', onChange)
onBeforeUnmount(() => query.removeEventListener('change', onChange))
</script>

<template>
  <div :class="['editor-shell', { compact }]" :data-compact="compact">
    <header class="topbar">
      <div class="top-left">
        <span class="doc-title ellipsis">{{ title }}</span>
        <span v-if="meta" class="doc-meta mono">{{ meta }}</span>
        <span v-else class="skel meta-skel" />
      </div>
      <UiButton
        id="export-btn"
        variant="primary"
        :size="compact ? 'sm' : 'md'"
        :disabled="exportDisabled"
        @click="emit('export')"
      >
        <UiIcon name="download" :size="14" />
        <span>{{ t('导出') }}</span>
      </UiButton>
    </header>

    <main class="preview">
      <slot name="preview" :compact="compact" />
    </main>

    <section class="dock">
      <div class="dock-card timeline-card"><slot name="timeline" :compact="compact" /></div>
      <div class="dock-card inspector-card"><slot name="inspector" :compact="compact" /></div>
    </section>
  </div>
</template>

<style scoped>
.editor-shell {
  width: 100vw;
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
  color: var(--text-primary);
  overflow: hidden;
}

.topbar {
  height: 46px;
  padding: 0 18px;
  background: var(--bg-surface);
  border-bottom: 1px solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
}
.compact .topbar {
  height: 42px;
  padding: 0 14px;
}
.top-left {
  display: flex;
  align-items: center;
  gap: 14px;
  min-width: 0;
}
.doc-title {
  font-size: 13px;
  font-weight: 600;
  min-width: 0;
}
.doc-meta {
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--bg-muted);
  padding: 2px 7px;
  border-radius: 5px;
  flex-shrink: 0;
}
.meta-skel {
  width: 68px;
  height: 18px;
}
.skel {
  background: var(--bg-hover);
  border-radius: 6px;
}

.preview {
  flex: 1;
  min-height: 0;
  padding: 18px 40px 12px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.compact .preview {
  padding: 12px 24px 8px;
}

.dock {
  height: 286px;
  padding: 0 18px 18px;
  display: grid;
  grid-template-columns: 58fr 42fr;
  gap: 14px;
  flex-shrink: 0;
}
.compact .dock {
  height: 234px;
  padding: 0 14px 14px;
  grid-template-columns: 54fr 46fr;
  gap: 12px;
}
.dock-card {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-xl);
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  min-height: 0;
}
.compact .dock-card {
  padding: 11px 14px;
  gap: 8px;
}
</style>
