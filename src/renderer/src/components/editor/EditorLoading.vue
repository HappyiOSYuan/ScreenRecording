<script setup lang="ts">
// 加载态（画板 8）：预览区 16:10 骨架 + 旋转指示，时间轴与参数区同结构骨架，导出按钮禁用。
import { t } from '../../i18n'
import UiIcon from '../ui/UiIcon.vue'
import EditorShell from './EditorShell.vue'

defineProps<{ title: string }>()
</script>

<template>
  <EditorShell :title="title" export-disabled>
    <template #preview="{ compact }">
      <div :class="['canvas-wrap', { compact }]">
        <div class="skel-canvas" role="status">
          <div class="ring"><UiIcon name="loader-circle" :size="20" spin class="spinner" /></div>
          <div class="head">{{ t('正在加载录制') }}</div>
          <div class="sub">{{ t('正在读取视频帧与生成自动缩放') }}</div>
        </div>
      </div>
    </template>

    <template #timeline>
      <div class="bar">
        <div class="transport">
          <span class="play-off"><UiIcon name="play" :size="13" /></span>
          <span class="time mono">--:--.- / --:--.-</span>
        </div>
        <div class="skel" style="width: 160px; height: 22px" />
      </div>
      <div class="grid">
        <div class="skel" style="width: 100%; height: 10px" />
        <div class="lane"><div class="skel fill" /></div>
        <div class="lane">
          <div class="skel" style="width: 14%; height: 100%" />
          <div class="skel" style="width: 18%; height: 100%" />
          <div class="skel" style="width: 12%; height: 100%" />
        </div>
      </div>
    </template>

    <template #inspector>
      <div class="cols">
        <div class="col">
          <div class="skel" style="height: 102px; border-radius: 10px" />
          <div class="skel" style="width: 96px; height: 16px" />
          <div class="swatches"><div v-for="n in 6" :key="n" class="skel sw" /></div>
        </div>
        <div class="col">
          <div class="skel" style="width: 84px; height: 15px" />
          <div class="skel" style="width: 100%; height: 26px" />
          <div class="skel" style="width: 100%; height: 26px" />
          <div class="skel" style="width: 100%; height: 26px" />
          <div class="skel" style="width: 100%; height: 26px" />
          <div class="skel" style="width: 100%; height: 22px" />
        </div>
      </div>
    </template>
  </EditorShell>
</template>

<style scoped>
.canvas-wrap {
  width: 100%;
  max-width: 780px;
}
.canvas-wrap.compact {
  max-width: 590px;
}
.skel {
  background: var(--bg-hover);
  border-radius: 6px;
}
.skel-canvas {
  width: 100%;
  aspect-ratio: 16 / 10;
  max-height: 100%;
  border-radius: var(--radius-lg);
  background: var(--bg-muted);
  border: 1px solid var(--border-strong);
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.ring {
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--accent-icon);
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.06);
}
.head {
  font-size: 13px;
  font-weight: 600;
}
.sub {
  font-size: 12px;
  color: var(--text-secondary);
}
.bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.transport {
  display: flex;
  align-items: center;
  gap: 9px;
}
.play-off {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background: var(--disabled-bg);
  color: var(--disabled-text);
  display: flex;
  align-items: center;
  justify-content: center;
}
.time {
  font-size: 12px;
  color: var(--text-secondary);
}
.grid {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  justify-content: center;
  padding-left: 62px;
}
.lane {
  height: 44px;
  background: var(--bg-muted);
  border-radius: var(--radius-md);
  padding: 8px;
  display: flex;
  gap: 18px;
}
.fill {
  width: 100%;
  height: 100%;
}
.cols {
  flex: 1;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  min-height: 0;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 11px;
  min-width: 0;
}
.swatches {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 7px;
}
.sw {
  aspect-ratio: 1;
}
</style>
