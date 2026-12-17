<script setup lang="ts">
// 图标：包装 lucide-vue-next，只收录设计稿 icons/ 里用到的图标；颜色跟随 currentColor。
import { computed } from 'vue'
import {
  AppWindow,
  Check,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Download,
  ExternalLink,
  FolderOpen,
  LoaderCircle,
  Mic,
  MicOff,
  Minus,
  Monitor,
  MousePointer2,
  Pause,
  Play,
  Plus,
  Scissors,
  Square,
  Trash2,
  Video,
  X,
  ZoomIn
} from 'lucide-vue-next'

const ICONS = {
  'app-window': AppWindow,
  check: Check,
  'chevron-down': ChevronDown,
  'chevron-right': ChevronRight,
  'circle-alert': CircleAlert,
  download: Download,
  'external-link': ExternalLink,
  'folder-open': FolderOpen,
  'loader-circle': LoaderCircle,
  mic: Mic,
  'mic-off': MicOff,
  minus: Minus,
  monitor: Monitor,
  'mouse-pointer-2': MousePointer2,
  pause: Pause,
  play: Play,
  plus: Plus,
  scissors: Scissors,
  square: Square,
  'trash-2': Trash2,
  video: Video,
  x: X,
  'zoom-in': ZoomIn
} as const

export type UiIconName = keyof typeof ICONS

const props = withDefaults(defineProps<{ name: UiIconName; size?: number; spin?: boolean }>(), {
  size: 16,
  spin: false
})

const component = computed(() => ICONS[props.name])
</script>

<template>
  <component :is="component" :size="props.size" :stroke-width="2" :class="['ui-icon', { 'ui-icon-spin': spin }]" aria-hidden="true" />
</template>

<style scoped>
.ui-icon {
  display: block;
  flex-shrink: 0;
  pointer-events: none;
}
.ui-icon-spin {
  animation: ui-spin 1100ms linear infinite;
}
</style>
