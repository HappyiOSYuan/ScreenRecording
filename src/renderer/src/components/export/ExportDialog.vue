<script setup lang="ts">
// 导出弹窗（handoff §3.9，画板 13–16）：同一个弹窗原位流转 选择规格 → 导出中 → 完成 / 失败。
// 导出期间弹窗外是遮罩（编辑器不可操作）；关闭窗口会被拦下并在弹窗里提示。
import { t } from '../../i18n'
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { formatClock } from '../../editor/playback'
import { loadWallpaperDataUrl } from '../../editor/wallpaper'
import { exportVideo, type ExportResult } from '../../export/exporter'
import { outputSize, type ExportPreset } from '../../export/presets'
import { useEditorStore } from '../../stores/editor'
import UiButton from '../ui/UiButton.vue'
import UiIcon from '../ui/UiIcon.vue'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ close: [] }>()
/** 导出进行中（EditorView 据此拦截窗口关闭相关的操作） */
const busy = defineModel<boolean>('busy', { default: false })

type Phase = 'choose' | 'running' | 'done' | 'failed'
const store = useEditorStore()
const isWin = window.api.platform === 'win32'

const phase = ref<Phase>('choose')
const preset = ref<ExportPreset>('1080p')
const outputPath = ref('')
const progress = ref({ frame: 0, total: 0 })
const elapsedMs = ref(0)
/** 存原始错误，文字随当前语言生成 */
const failure = ref<unknown>(null)
const errorText = computed(() => (failure.value === null ? '' : describeError(failure.value)))
const result = ref<ExportResult | null>(null)
const closeNotice = ref(false)
const root = ref<HTMLElement | null>(null)

let abort: AbortController | null = null
let timer = 0

const folderName = computed(() => store.dir.split('/').filter(Boolean).pop() ?? t('录制'))
const defaultName = computed(() => `${folderName.value}.mp4`)
const fileName = computed(() => (outputPath.value ? (outputPath.value.split('/').pop() ?? defaultName.value) : defaultName.value))
const size = (p: ExportPreset): { w: number; h: number } => outputSize(p, store.frameW, store.frameH)
const sizeText = (p: ExportPreset): string => `${size(p).w} × ${size(p).h}`
const trimText = computed(() => formatClock(store.trimDuration))
const percent = computed(() =>
  progress.value.total > 0 ? Math.min(100, Math.floor((progress.value.frame / progress.value.total) * 100)) : 0
)
const framesText = computed(
  () => t('{done} / {total} 帧', { done: progress.value.frame.toLocaleString('en-US'), total: progress.value.total.toLocaleString('en-US') })
)
/** 已用时间 mm:ss */
const elapsedText = computed(() => {
  const s = Math.floor(elapsedMs.value / 1000)
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`
})

function describeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (/ENOSPC|no space left/i.test(raw)) return t('导出失败：磁盘空间不足')
  const cleaned = raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
  return t('导出失败：{reason}', { reason: cleaned })
}

function stopTimer(): void {
  if (timer) window.clearInterval(timer)
  timer = 0
}

async function run(path: string): Promise<void> {
  const meta = store.meta
  const snap = store.snapshot()
  if (!meta || !snap) return
  outputPath.value = path
  phase.value = 'running'
  busy.value = true
  progress.value = { frame: 0, total: 0 }
  elapsedMs.value = 0
  failure.value = null
  closeNotice.value = false
  const t0 = performance.now()
  stopTimer()
  timer = window.setInterval(() => {
    elapsedMs.value = performance.now() - t0
  }, 250)
  const ac = new AbortController()
  abort = ac
  store.pause()
  try {
    // 壁纸背景：先转成 data URL（合成器直接读壁纸 id 会得到黑底）
    if (snap.background.type === 'wallpaper') {
      snap.background = { type: 'wallpaper', value: await loadWallpaperDataUrl(snap.background.value) }
    }
    const r = await exportVideo({
      recordingDir: store.dir,
      project: snap,
      meta,
      cursorText: store.cursorText,
      outputPath: path,
      preset: preset.value,
      signal: ac.signal,
      onProgress: (p) => {
        progress.value = { frame: p.frame, total: p.total }
        elapsedMs.value = p.elapsedMs
      }
    })
    result.value = r
    phase.value = 'done'
    store.markExported()
    void window.api.export.report(path, true)
  } catch (err) {
    if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      phase.value = 'choose'
    } else {
      failure.value = err
      phase.value = 'failed'
      void window.api.export.report(path, false)
    }
  } finally {
    stopTimer()
    abort = null
    busy.value = false
    void focusPrimary()
  }
}

async function start(): Promise<void> {
  const path = await window.api.export.chooseOutput(defaultName.value)
  if (!path) return // 取消选择：留在选择规格
  await run(path)
}

function cancelExport(): void {
  abort?.abort()
}

function retry(): void {
  if (outputPath.value) void run(outputPath.value)
  else void start()
}

function close(): void {
  if (phase.value === 'running') return
  emit('close')
}

function reveal(): void {
  if (outputPath.value) void window.api.export.reveal(outputPath.value)
}

// ---- 打开 / 焦点 / 键盘 ----

async function focusPrimary(): Promise<void> {
  await nextTick()
  const el = root.value?.querySelector<HTMLElement>('[data-primary]')
  ;(el ?? root.value)?.focus()
}

watch(
  () => props.open,
  (open) => {
    if (!open) return
    phase.value = 'choose'
    outputPath.value = ''
    failure.value = null
    result.value = null
    closeNotice.value = false
    preset.value = store.project?.export.preset ?? '1080p'
    store.pause()
    void focusPrimary()
  }
)

function onKeydown(e: KeyboardEvent): void {
  if (!props.open) return
  if (e.key === 'Escape') {
    e.preventDefault()
    close()
    return
  }
  if (e.key !== 'Tab' || !root.value) return
  const items = [...root.value.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')]
  if (items.length === 0) return
  const first = items[0]
  const last = items[items.length - 1]
  const active = document.activeElement
  if (e.shiftKey && (active === first || !root.value.contains(active))) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && (active === last || !root.value.contains(active))) {
    e.preventDefault()
    first.focus()
  }
}

/** 导出中关闭窗口：拦下并在弹窗里提示 */
function onBeforeUnload(e: BeforeUnloadEvent): void {
  if (phase.value !== 'running') return
  e.preventDefault()
  e.returnValue = ''
  closeNotice.value = true
}

window.addEventListener('keydown', onKeydown)
window.addEventListener('beforeunload', onBeforeUnload)
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', onBeforeUnload)
  stopTimer()
  abort?.abort()
})
</script>

<template>
  <Transition name="dlg" appear>
    <div v-if="open" class="scrim" data-testid="export-scrim" @pointerdown.self="close">
      <div
        ref="root"
        class="modal"
        role="dialog"
        aria-modal="true"
        :aria-label="phase === 'running' ? t('正在导出') : t('导出视频')"
        tabindex="-1"
        data-testid="export-dialog"
        :data-phase="phase"
      >
        <!-- 13 选择规格 -->
        <template v-if="phase === 'choose'">
          <div class="hd">
            <h3>{{ t('导出视频') }}</h3>
            <button type="button" class="x" :aria-label="t('关闭')" data-testid="export-close" @click="close">
              <UiIcon name="x" :size="16" />
            </button>
          </div>
          <div class="file-bar">
            <span class="ellipsis">{{ defaultName }}</span>
            <span class="mono sec">{{ trimText }}</span>
          </div>
          <div class="opts" role="radiogroup" :aria-label="t('导出规格')">
            <button
              v-for="o in [
                { id: '1080p' as const, name: '1080p' },
                { id: 'source' as const, name: t('原始分辨率') }
              ]"
              :key="o.id"
              type="button"
              role="radio"
              :aria-checked="preset === o.id"
              :class="['opt', { selected: preset === o.id }]"
              :data-testid="`export-preset-${o.id}`"
              @click="preset = o.id"
            >
              <span>
                <span class="opt-name">{{ o.name }}</span>
                <span class="opt-dim mono">{{ sizeText(o.id) }}</span>
              </span>
              <span :class="['radio', { on: preset === o.id }]"><span v-if="preset === o.id" class="dot" /></span>
            </button>
          </div>
          <div class="footer">
            <UiButton data-testid="export-cancel-choose" @click="close">{{ t('取消') }}</UiButton>
            <UiButton variant="primary" data-primary data-testid="export-start" @click="start">
              <UiIcon name="download" :size="14" />
              <span>{{ t('开始导出') }}</span>
            </UiButton>
          </div>
        </template>

        <!-- 14 导出中 -->
        <template v-else-if="phase === 'running'">
          <div class="hd">
            <h3>{{ t('正在导出') }}</h3>
            <span class="pct mono" data-testid="export-percent">{{ percent }}%</span>
          </div>
          <div class="file-bar">
            <span class="ellipsis">{{ fileName }}</span>
            <span class="mono sec">{{ sizeText(preset) }}</span>
          </div>
          <div class="prog">
            <div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="percent">
              <div class="fill" :style="{ width: `${percent}%` }" />
            </div>
            <div class="meta mono">
              <span data-testid="export-frames">{{ framesText }}</span>
              <span data-testid="export-elapsed">{{ t('已用 {time}', { time: elapsedText }) }}</span>
            </div>
          </div>
          <p v-if="closeNotice" class="notice" data-testid="export-close-notice">{{ t('正在导出，请先取消导出再关闭窗口。') }}</p>
          <div class="footer">
            <UiButton data-primary data-testid="export-cancel" @click="cancelExport">{{ t('取消') }}</UiButton>
          </div>
        </template>

        <!-- 15 完成 -->
        <template v-else-if="phase === 'done'">
          <div class="done-hd">
            <span class="badge success"><UiIcon name="check" :size="18" /></span>
            <div>
              <div class="done-title">{{ t('导出完成') }}</div>
              <div class="done-file ellipsis">{{ fileName }}</div>
            </div>
          </div>
          <div class="file-bar">
            <span class="sec">{{ t('输出尺寸') }}</span>
            <span class="mono" data-testid="export-size">{{ sizeText(preset) }}</span>
          </div>
          <div class="footer">
            <UiButton data-testid="export-finish" @click="close">{{ t('完成') }}</UiButton>
            <UiButton variant="primary" data-primary data-testid="export-reveal" @click="reveal">
              <UiIcon name="folder-open" :size="14" />
              <span>{{ isWin ? t('在资源管理器中显示') : t('在 Finder 中显示') }}</span>
            </UiButton>
          </div>
        </template>

        <!-- 16 失败 -->
        <template v-else>
          <div class="hd">
            <div class="fail-title">
              <span class="badge danger"><UiIcon name="circle-alert" :size="18" /></span>
              <h3>{{ t('导出失败') }}</h3>
            </div>
            <button type="button" class="x" :aria-label="t('关闭')" data-testid="export-close" @click="close">
              <UiIcon name="x" :size="16" />
            </button>
          </div>
          <p class="error" data-testid="export-error">{{ errorText }}</p>
          <div class="footer">
            <UiButton data-testid="export-cancel-failed" @click="close">{{ t('取消') }}</UiButton>
            <UiButton variant="primary" data-primary data-testid="export-retry" @click="retry">{{ t('重试') }}</UiButton>
          </div>
        </template>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  z-index: 100;
  background: rgba(15, 23, 42, 0.24);
  display: flex;
  align-items: center;
  justify-content: center;
}
.modal {
  width: 420px;
  max-width: calc(100vw - 32px);
  background: var(--bg-surface);
  border: 1px solid var(--overlay-border);
  border-radius: var(--radius-2xl);
  box-shadow: var(--shadow-modal);
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  gap: 16px;
  outline: none;
}
.dlg-enter-active {
  transition: opacity 200ms ease-out;
}
.dlg-leave-active {
  transition: opacity 150ms ease-out;
}
.dlg-enter-active .modal {
  transition:
    opacity 200ms ease-out,
    transform 200ms ease-out;
}
.dlg-leave-active .modal {
  transition:
    opacity 150ms ease-out,
    transform 150ms ease-out;
}
.dlg-enter-from,
.dlg-leave-to {
  opacity: 0;
}
.dlg-enter-from .modal,
.dlg-leave-to .modal {
  opacity: 0;
  transform: scale(0.96);
}
@media (prefers-reduced-motion: reduce) {
  .dlg-enter-active,
  .dlg-leave-active,
  .dlg-enter-active .modal,
  .dlg-leave-active .modal {
    transition-duration: 80ms;
  }
  .dlg-enter-from .modal,
  .dlg-leave-to .modal {
    transform: none;
  }
}

.hd {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
h3 {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  line-height: 1.35;
  color: var(--text-primary);
}
.x {
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: default;
  transition: background-color 150ms ease-out;
}
.x:hover {
  background: var(--bg-muted);
}
.pct {
  font-size: 14px;
  font-weight: 600;
  color: var(--accent-text);
}
.file-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-radius: var(--radius-md);
  background: var(--bg-subtle);
  border: 1px solid var(--border-default);
  font-size: 12px;
  color: var(--text-primary);
  min-width: 0;
}
.file-bar .mono {
  flex-shrink: 0;
}
.sec {
  color: var(--text-secondary);
}
.opts {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.opt {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  padding: 13px 14px;
  text-align: left;
  border: 1.5px solid var(--border-default);
  border-radius: var(--radius-lg);
  background: var(--bg-surface);
  cursor: default;
  transition:
    background-color 150ms ease-out,
    border-color 150ms ease-out;
}
.opt:hover:not(.selected) {
  background: var(--bg-subtle);
  border-color: var(--border-strong);
}
.opt.selected {
  border-color: var(--accent-icon);
  background: var(--accent-soft);
}
.opt-name {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.opt.selected .opt-name {
  color: var(--accent-ink);
}
.opt-dim {
  display: block;
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}
.opt.selected .opt-dim {
  color: var(--accent-text);
}
.radio {
  width: 18px;
  height: 18px;
  border-radius: 50%;
  border: 1.5px solid var(--switch-off);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.radio.on {
  border-color: var(--accent);
  background: var(--accent);
}
.dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #fff;
}
.prog {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.bar {
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--border-default);
  overflow: hidden;
}
.fill {
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--accent);
  transition: width 120ms ease-out;
}
.meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--text-secondary);
}
.notice {
  margin: 0;
  font-size: 12px;
  color: var(--warning-text);
}
.footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  padding-top: 4px;
}
.done-hd {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
}
.done-title {
  font-size: 15px;
  font-weight: 600;
  color: var(--text-primary);
}
.done-file {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}
.fail-title {
  display: flex;
  align-items: center;
  gap: 10px;
}
.badge {
  width: 36px;
  height: 36px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.badge.success {
  background: var(--success-bg);
  color: var(--success-text);
}
.badge.danger {
  width: 34px;
  height: 34px;
  background: var(--danger-bg);
  color: var(--danger-text);
}
.error {
  margin: 0;
  background: var(--danger-bg);
  border: 1px solid var(--danger-border);
  border-radius: 9px;
  padding: 10px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--danger-text);
  user-select: text;
  word-break: break-all;
}
</style>
