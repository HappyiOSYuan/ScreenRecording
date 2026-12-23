<script setup lang="ts">
// 参数面板：当前缩放卡、背景、画框与光标。
// 基准布局（≥1260×780）：两栏——左「当前缩放 + 背景」，右「画框与光标」；
// 紧凑布局（1100×700）：顶部三段分页「当前缩放 / 背景与画框 / 光标」（画板 11/12）。
import { t } from '../../i18n'
import { computed, ref, watch } from 'vue'
import {
  GRADIENT_PRESETS,
  SOLID_PRESETS,
  WALLPAPER_PRESETS
} from '@shared/backgrounds'
import { formatClock } from '../../editor/playback'
import { useEditorStore, ZOOM_SCALE_RANGE } from '../../stores/editor'
import UiButton from '../ui/UiButton.vue'
import UiIcon from '../ui/UiIcon.vue'
import UiSegmented from '../ui/UiSegmented.vue'
import UiSlider from '../ui/UiSlider.vue'
import UiSwitch from '../ui/UiSwitch.vue'

defineProps<{ compact: boolean }>()
const store = useEditorStore()
const p = computed(() => store.project!)

// ---- 当前缩放 ----

const zoom = computed(() => store.selectedZoom)
const zoomTag = computed(() => (zoom.value?.origin === 'auto' ? t('自动生成') : t('手动修改')))
const zoomRange = computed(() =>
  zoom.value ? t('{start} 至 {end}', { start: formatClock(zoom.value.start), end: formatClock(zoom.value.end) }) : ''
)
const zoomLength = computed(() => (zoom.value ? (zoom.value.end - zoom.value.start).toFixed(1) : ''))
const zoomScale = computed({
  get: () => zoom.value?.scale ?? ZOOM_SCALE_RANGE.default,
  set: (v: number) => {
    if (zoom.value) store.setZoomScale(zoom.value.id, v)
  }
})
const fmtScale = (v: number): string => `${v.toFixed(1)}×`

function removeZoom(): void {
  if (zoom.value) store.deleteZoom(zoom.value.id)
}

// ---- 背景 ----

type BgTab = 'color' | 'gradient' | 'wallpaper'
const bgTab = ref<BgTab>(p.value.background.type)
watch(
  () => p.value.background.type,
  (t) => {
    bgTab.value = t
  }
)
const bgTabs = computed<{ value: BgTab; label: string }[]>(() => [
  { value: 'color', label: t('纯色') },
  { value: 'gradient', label: t('渐变') },
  { value: 'wallpaper', label: t('壁纸') }
])
interface Swatch {
  id: string
  name: string
  css: string
}
// 设计稿每类 6 个色块（6 列等宽）
const swatches = computed<Swatch[]>(() => {
  if (bgTab.value === 'color') return SOLID_PRESETS.slice(0, 6)
  if (bgTab.value === 'gradient') return GRADIENT_PRESETS.slice(0, 6)
  return WALLPAPER_PRESETS
})
const isActive = (id: string): boolean => p.value.background.type === bgTab.value && p.value.background.value === id
const pickBackground = (id: string): void => store.setBackground({ type: bgTab.value, value: id })

// ---- 画框与光标滑块 ----

interface Row {
  id: string
  label: string
  min: number
  max: number
  step: number
  value: number
  format: (v: number) => string
  set: (v: number) => void
}
const frameRows = computed<Row[]>(() => [
  {
    id: 'padding',
    label: t('留白'),
    min: 0,
    max: 20,
    step: 1,
    value: Math.round(p.value.frame.padding * 100),
    format: (v) => `${v}%`,
    set: (v) => store.setFrame({ padding: v / 100 })
  },
  {
    id: 'radius',
    label: t('圆角'),
    min: 0,
    max: 24,
    step: 1,
    value: Math.round(p.value.frame.radius),
    format: (v) => `${v} px`,
    set: (v) => store.setFrame({ radius: v })
  },
  {
    id: 'shadow',
    label: t('阴影'),
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(p.value.frame.shadow * 100),
    format: (v) => `${v}%`,
    set: (v) => store.setFrame({ shadow: v / 100 })
  }
])
const cursorRows = computed<Row[]>(() => [
  {
    id: 'cursor-size',
    label: t('光标大小'),
    min: 1.0,
    max: 2.5,
    step: 0.1,
    value: Math.round(p.value.cursor.size * 10) / 10,
    format: fmtScale,
    set: (v) => store.setCursor({ size: v })
  },
  {
    id: 'cursor-smoothing',
    label: t('光标平滑'),
    min: 0,
    max: 100,
    step: 5,
    value: Math.round(p.value.cursor.smoothing * 100),
    format: (v) => `${v}%`,
    set: (v) => store.setCursor({ smoothing: v / 100 })
  }
])
const ripple = computed({
  get: () => p.value.cursor.click === 'ripple',
  set: (on: boolean) => store.setCursor({ click: on ? 'ripple' : 'none' })
})
const hideWhenIdle = computed({
  get: () => p.value.cursor.hideWhenIdle,
  set: (on: boolean) => store.setCursor({ hideWhenIdle: on })
})

// ---- 紧凑布局分页 ----

type Page = 'zoom' | 'style' | 'cursor'
const page = ref<Page>('zoom')
const pages = computed<{ value: Page; label: string }[]>(() => [
  { value: 'zoom', label: t('当前缩放', { ctx: 'tab' }) },
  { value: 'style', label: t('背景与画框') },
  { value: 'cursor', label: t('光标') }
])
// 选中片段时自动切到「当前缩放」
watch(
  () => store.selectedZoomId,
  (id) => {
    if (id) page.value = 'zoom'
  }
)
</script>

<template>
  <!-- ============ 基准布局：两栏 ============ -->
  <div v-if="!compact" class="two-col" data-testid="inspector">
    <div class="col">
      <div v-if="zoom" class="zoom-card" data-testid="zoom-card">
        <div class="hd">
          <div class="hd-left">
            <span class="title ink">{{ t('当前缩放') }}</span>
            <span class="tag">{{ zoomTag }}</span>
          </div>
          <button type="button" class="danger-icon" :aria-label="t('删除缩放片段')" @click="removeZoom">
            <UiIcon name="trash-2" :size="13" />
          </button>
        </div>
        <div class="range mono">{{ zoomRange }}</div>
        <div class="slider-row">
          <div class="slider-head">
            <span class="ink">{{ t('放大倍数') }}</span>
            <span class="val accent mono">{{ fmtScale(zoomScale) }}</span>
          </div>
          <UiSlider v-model="zoomScale" :min="ZOOM_SCALE_RANGE.min" :max="ZOOM_SCALE_RANGE.max" :step="ZOOM_SCALE_RANGE.step" :label="t('放大倍数')" />
        </div>
      </div>
      <div v-else class="zoom-empty" data-testid="zoom-empty">
        <div class="hd">
          <span class="title">{{ t('缩放片段') }}</span>
          <UiButton class="add-btn" size="sm" @click="store.addZoom()">
            <UiIcon name="plus" :size="12" />
            <span>{{ t('添加缩放') }}</span>
          </UiButton>
        </div>
        <div class="empty-text">{{ t('未选中缩放片段') }}</div>
      </div>

      <div class="bg-block">
        <div class="hd">
          <span class="title">{{ t('背景') }}</span>
          <div class="bg-seg"><UiSegmented v-model="bgTab" :options="bgTabs" :label="t('背景类型')" /></div>
        </div>
        <div class="swatch-grid">
          <button
            v-for="s in swatches"
            :key="s.id"
            type="button"
            :class="['swatch', { active: isActive(s.id) }]"
            :style="{ background: s.css }"
            :title="s.name"
            :aria-label="s.name"
            :aria-pressed="isActive(s.id)"
            @click="pickBackground(s.id)"
          />
        </div>
      </div>
    </div>

    <div class="frame-box">
      <div class="title">{{ t('画框与光标') }}</div>
      <div v-for="r in frameRows" :key="r.id" class="slider-row">
        <div class="slider-head">
          <span>{{ r.label }}</span>
          <span class="val mono">{{ r.format(r.value) }}</span>
        </div>
        <UiSlider :model-value="r.value" :min="r.min" :max="r.max" :step="r.step" :label="r.label" @update:model-value="r.set" />
      </div>
      <div class="pair">
        <div v-for="r in cursorRows" :key="r.id" class="slider-row">
          <div class="slider-head">
            <span>{{ r.label }}</span>
            <span class="val mono">{{ r.format(r.value) }}</span>
          </div>
          <UiSlider :model-value="r.value" :min="r.min" :max="r.max" :step="r.step" :label="r.label" @update:model-value="r.set" />
        </div>
      </div>
      <div class="switch-list">
        <div class="switch-row">
          <span>{{ t('点击涟漪') }}</span>
          <UiSwitch v-model="ripple" :label="t('点击涟漪')" />
        </div>
        <div class="switch-row">
          <span>{{ t('静止时隐藏光标') }}</span>
          <UiSwitch v-model="hideWhenIdle" :label="t('静止时隐藏光标')" />
        </div>
      </div>
    </div>
  </div>

  <!-- ============ 紧凑布局：三段分页 ============ -->
  <template v-else>
    <UiSegmented v-model="page" :options="pages" :label="t('参数分页')" class="tabs" />

    <div v-if="page === 'zoom'" class="page" data-testid="page-zoom">
      <template v-if="zoom">
        <div class="hd">
          <div class="zoom-head">
            <div class="hd-left">
              <span class="title">{{ t('缩放片段') }}</span>
              <span class="tag">{{ zoomTag }}</span>
            </div>
            <span class="range mono">{{ t('{range}（{length}s）', { range: zoomRange, length: zoomLength }) }}</span>
          </div>
          <button type="button" class="danger-soft" @click="removeZoom">
            <UiIcon name="trash-2" :size="12" />
            <span>{{ t('删除') }}</span>
          </button>
        </div>
        <div class="slider-row">
          <div class="slider-head">
            <span>{{ t('放大倍数') }}</span>
            <span class="val accent mono">{{ fmtScale(zoomScale) }}</span>
          </div>
          <UiSlider v-model="zoomScale" :min="ZOOM_SCALE_RANGE.min" :max="ZOOM_SCALE_RANGE.max" :step="ZOOM_SCALE_RANGE.step" :label="t('放大倍数')" />
        </div>
        <div class="time-pair">
          <div class="hd"><span class="muted">{{ t('开始') }}</span><span class="mono strong">{{ formatClock(zoom.start) }}</span></div>
          <div class="hd"><span class="muted">{{ t('结束') }}</span><span class="mono strong">{{ formatClock(zoom.end) }}</span></div>
        </div>
      </template>
      <div v-else class="zoom-empty" data-testid="zoom-empty">
        <div class="hd">
          <span class="title">{{ t('缩放片段') }}</span>
          <UiButton class="add-btn" size="sm" @click="store.addZoom()">
            <UiIcon name="plus" :size="12" />
            <span>{{ t('添加缩放') }}</span>
          </UiButton>
        </div>
        <div class="empty-text">{{ t('未选中缩放片段') }}</div>
      </div>
    </div>

    <div v-else-if="page === 'style'" class="page style-page" data-testid="page-style">
      <div class="bg-block">
        <div class="hd">
          <span class="title">{{ t('背景') }}</span>
          <div class="bg-seg"><UiSegmented v-model="bgTab" :options="bgTabs" :label="t('背景类型')" /></div>
        </div>
        <div class="swatch-grid">
          <button
            v-for="s in swatches"
            :key="s.id"
            type="button"
            :class="['swatch', { active: isActive(s.id) }]"
            :style="{ background: s.css }"
            :title="s.name"
            :aria-label="s.name"
            :aria-pressed="isActive(s.id)"
            @click="pickBackground(s.id)"
          />
        </div>
      </div>
      <div class="frame-col">
        <div class="title">{{ t('画框') }}</div>
        <div v-for="r in frameRows" :key="r.id" class="slider-row">
          <div class="slider-head">
            <span>{{ r.label }}</span>
            <span class="val mono">{{ r.format(r.value) }}</span>
          </div>
          <UiSlider :model-value="r.value" :min="r.min" :max="r.max" :step="r.step" :label="r.label" @update:model-value="r.set" />
        </div>
      </div>
    </div>

    <div v-else class="page cursor-page" data-testid="page-cursor">
      <div v-for="r in cursorRows" :key="r.id" class="slider-row">
        <div class="slider-head">
          <span>{{ r.label }}</span>
          <span class="val mono">{{ r.format(r.value) }}</span>
        </div>
        <UiSlider :model-value="r.value" :min="r.min" :max="r.max" :step="r.step" :label="r.label" @update:model-value="r.set" />
      </div>
      <div class="switch-row">
        <span>{{ t('点击涟漪') }}</span>
        <UiSwitch v-model="ripple" :label="t('点击涟漪')" />
      </div>
      <div class="switch-row">
        <span>{{ t('静止时隐藏光标') }}</span>
        <UiSwitch v-model="hideWhenIdle" :label="t('静止时隐藏光标')" />
      </div>
    </div>
  </template>
</template>

<style scoped>
.two-col {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
}
.col {
  display: flex;
  flex-direction: column;
  gap: 11px;
  min-width: 0;
}
.hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.hd-left {
  display: flex;
  align-items: center;
  gap: 6px;
}
.title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-primary);
}
.title.ink {
  color: var(--accent-ink);
}
.ink {
  color: var(--accent-ink);
}
.muted {
  font-size: 12px;
  color: var(--text-secondary);
}
.strong {
  font-size: 12px;
  font-weight: 500;
}

/* 当前缩放卡：选中 / 未选中等高，下方「背景」不跳动 */
.zoom-card,
.zoom-empty {
  height: 112px;
  flex-shrink: 0;
  border-radius: var(--radius-lg);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.zoom-card {
  background: var(--accent-soft);
  border: 1px solid var(--accent-border);
}
.zoom-empty {
  background: var(--bg-subtle);
  border: 1px dashed var(--border-strong);
  gap: 9px;
}
.page .zoom-empty {
  height: auto;
  padding: 11px 12px;
}
.empty-text {
  font-size: 12px;
  color: var(--text-secondary);
  padding: 12px 0 8px;
}
.tag {
  font-size: 11px;
  font-weight: 500;
  padding: 1px 7px;
  border-radius: var(--radius-pill);
  background: var(--bg-surface);
  border: 1px solid var(--accent-border);
  color: var(--accent-ink);
}
.range {
  font-size: 11px;
  color: var(--accent-text);
}
.page .range {
  color: var(--text-secondary);
}
.add-btn.add-btn {
  height: 24px;
  padding: 0 9px;
  font-size: 11px;
  border-radius: 6px;
}
.danger-icon {
  width: 26px;
  height: 26px;
  border-radius: 6px;
  background: var(--bg-surface);
  border: 1px solid var(--danger-border);
  color: var(--danger-text);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  cursor: default;
  transition: background-color 150ms ease-out;
}
.danger-icon:hover {
  background: var(--danger-bg);
}
.danger-soft {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 26px;
  padding: 0 9px;
  border-radius: 7px;
  border: 1px solid var(--danger-border);
  background: var(--danger-bg);
  color: var(--danger-text);
  font-size: 12px;
  font-weight: 500;
  white-space: nowrap;
  cursor: default;
}

/* 滑块行 */
.slider-row {
  display: flex;
  flex-direction: column;
}
.slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-primary);
}
.val {
  font-size: 12px;
  color: var(--text-secondary);
}
.val.accent {
  color: var(--accent-text);
  font-weight: 600;
}

/* 背景 */
.bg-block {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bg-seg {
  width: 150px;
}
/* 英文选项更长 */
.bg-seg:lang(en) {
  width: 180px;
}
.swatch-grid {
  display: grid;
  grid-template-columns: repeat(6, 1fr);
  gap: 7px;
}
.swatch {
  aspect-ratio: 1;
  min-width: 0;
  padding: 0;
  border-radius: 7px;
  border: 1.5px solid var(--overlay-border);
  background-size: cover;
  cursor: default;
  transition: box-shadow 150ms ease-out;
}
.swatch.active {
  border-color: var(--accent-icon);
  box-shadow:
    0 0 0 2px var(--bg-surface),
    0 0 0 4px var(--accent-icon);
}

/* 画框与光标 */
.frame-box {
  background: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  /* 面板高度固定：竖向间距收紧到两个开关行都放得下 */
  padding: 7px 12px 6px;
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
/* 光标大小 / 平滑并排；每个控件不足 110px 宽时自动上下排列 */
.pair {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(90px, 1fr));
  gap: 4px 10px;
}
.switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  gap: 10px;
}
.switch-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-top: 2px;
}

/* 紧凑布局 */
.tabs {
  flex-shrink: 0;
}
.page {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.zoom-head {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.time-pair {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 10px;
  padding-top: 6px;
  border-top: 1px solid var(--border-default);
}
.style-page {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 14px;
  align-content: start;
}
.frame-col {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.cursor-page {
  gap: 8px;
}
</style>
