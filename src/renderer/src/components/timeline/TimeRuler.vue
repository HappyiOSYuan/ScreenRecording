<script setup lang="ts">
// 刻度尺：按可视时长选主刻度间隔（handoff §4.1）。点击或拖动任意位置定位播放头（由 Timeline 处理指针）。
import { computed } from 'vue'
import { buildTicks, formatTick, tickStep, timeToX, visibleDuration, type Viewport } from './timelineMath'

const props = defineProps<{ vp: Viewport }>()
const emit = defineEmits<{ scrub: [e: PointerEvent] }>()

/** 刻度文字最大宽度（mm:ss ≈ 34px，h:mm:ss ≈ 48px），超出轨道右缘的不画 */
const LABEL_W = 48

const ticks = computed(() => {
  const vis = visibleDuration(props.vp.duration, props.vp.level)
  const step = tickStep(vis)
  const hours = props.vp.duration >= 3600
  return buildTicks(props.vp.viewStart, vis, step, props.vp.duration)
    .map((t) => ({ t, x: timeToX(t, props.vp), text: formatTick(t, hours) }))
    .filter((k) => k.x + (hours ? LABEL_W : 34) <= props.vp.width + 1)
})
</script>

<template>
  <div class="ruler-row">
    <div class="spacer" />
    <div class="ruler" data-testid="time-ruler" @pointerdown="emit('scrub', $event)">
      <span v-for="k in ticks" :key="k.t" class="tick mono" :style="{ left: `${k.x}px` }">{{ k.text }}</span>
    </div>
  </div>
</template>

<style scoped>
.ruler-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  height: 18px;
}
.spacer {
  width: 54px;
  flex-shrink: 0;
}
.ruler {
  position: relative;
  flex: 1;
  height: 100%;
  margin: 0 1px;
  cursor: pointer;
}
.tick {
  position: absolute;
  bottom: 0;
  font-size: 11px;
  line-height: 1.2;
  color: var(--text-secondary);
  white-space: nowrap;
  pointer-events: none;
}
</style>
