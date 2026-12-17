<script setup lang="ts">
// 播放头（handoff §3.6）：顶部圆角指示头 + 2px 竖线，贯穿刻度尺与两条轨道；热区 14px，ew-resize。
// 线条画在缩放片段下方（片段 z-index 更高），所以片段里的文字永远不会被它压住。
defineProps<{ x: number; dragging?: boolean }>()
const emit = defineEmits<{ down: [e: PointerEvent] }>()
</script>

<template>
  <div
    :class="['playhead', { dragging }]"
    data-testid="playhead"
    :style="{ transform: `translateX(${x - 6}px)` }"
    @pointerdown="emit('down', $event)"
  >
    <span class="head" />
    <span class="line" />
  </div>
</template>

<style scoped>
.playhead {
  position: absolute;
  top: 14px;
  bottom: 0;
  left: 0;
  width: 14px;
  z-index: 4;
  cursor: ew-resize;
  pointer-events: auto;
  will-change: transform;
}
.head {
  position: absolute;
  top: 0;
  left: 1px;
  width: 12px;
  height: 11px;
  border-radius: 3px 3px 5px 5px;
  background: var(--focus-ring);
}
.line {
  position: absolute;
  top: 8px;
  bottom: 0;
  left: 6px;
  width: 2px;
  background: var(--focus-ring);
}
</style>
