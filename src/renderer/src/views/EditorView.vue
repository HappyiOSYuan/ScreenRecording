<script setup lang="ts">
// 编辑器窗口（?view=editor&dir=<录制目录>）：打开录制 → 预览 / 参数面板 / 时间轴 / 导出弹窗。
// 修改经 stores/editor 的 action 进入 project，自动保存写 project.json。
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import EditorLoading from '../components/editor/EditorLoading.vue'
import ExportDialog from '../components/export/ExportDialog.vue'
import EditorShell from '../components/editor/EditorShell.vue'
import InspectorPanel from '../components/editor/InspectorPanel.vue'
import PreviewStage from '../components/editor/PreviewStage.vue'
import Timeline from '../components/timeline/Timeline.vue'
import UiButton from '../components/ui/UiButton.vue'
import UiIcon from '../components/ui/UiIcon.vue'
import { createAutosave } from '../editor/autosave'
import { useEditorStore } from '../stores/editor'
import { isCommandOnly } from '../platform'

// main.ts 对 ?view= 窗口不装 Pinia：这里自建并设为当前（子组件的 useEditorStore() 取到同一个）
setActivePinia(createPinia())
const store = useEditorStore()

const dir = new URLSearchParams(location.search).get('dir') ?? ''
const title = computed(() => dir.split(/[\\/]/).filter(Boolean).pop() ?? '录制')
const sizeText = computed(() => (store.meta ? `${store.meta.sizePixels.w}×${store.meta.sizePixels.h}` : undefined))

const exportOpen = ref(false)
const exporting = ref(false)
function openExport(): void {
  if (store.previewReady) exportOpen.value = true
}

const autosave = createAutosave(async () => {
  const snap = store.snapshot()
  if (snap) await window.api.project.save(store.dir, snap)
})
watch(
  () => store.revision,
  () => autosave.schedule()
)

/** 焦点在这些控件上时，空格 / 方向键 / 删除键交给控件自己 */
function ownsKeys(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el) return false
  if (el.isContentEditable) return true
  if (['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON'].includes(el.tagName)) return true
  const role = el.getAttribute('role')
  return role === 'slider' || role === 'switch' || role === 'radio'
}

function onKeydown(e: KeyboardEvent): void {
  if (exportOpen.value) return // 导出弹窗打开时，编辑快捷键一律不响应（弹窗自己处理 Esc / Tab）
  if (isCommandOnly(e) && e.key.toLowerCase() === 'e') {
    e.preventDefault()
    openExport()
    return
  }
  if (e.metaKey || e.ctrlKey || e.altKey || !store.previewReady) return
  if (e.key === 'Escape') {
    store.selectZoom(null)
    return
  }
  if (ownsKeys(e.target)) return
  if (e.key === ' ') {
    e.preventDefault()
    void store.toggle()
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && store.selectedZoomId) {
    e.preventDefault()
    store.deleteZoom(store.selectedZoomId)
  } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !store.selectedZoomId) {
    e.preventDefault()
    const step = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1)
    void store.seek(store.currentTime + step)
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('beforeunload', autosave.flushNow)
  void store.open(dir)
  // 测试钩子（和 dev 测试页同类）：e2e 通过它调用 store action、读取播放统计
  ;(window as unknown as { __editorTest: unknown }).__editorTest = { store }
})

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('beforeunload', autosave.flushNow)
  autosave.flushNow()
  autosave.dispose()
})

function revealFolder(): void {
  void window.api.export.reveal(dir)
}
</script>

<template>
  <EditorLoading v-if="store.loading" :title="title" />

  <main v-else-if="store.error" class="error-screen">
    <div class="error-card">
      <UiIcon name="circle-alert" :size="20" class="error-icon" />
      <p id="editor-error" class="error-text">无法打开录制：{{ store.error }}</p>
      <UiButton id="reveal-btn" @click="revealFolder">
        <UiIcon name="folder-open" :size="14" />
        <span>打开录制文件夹</span>
      </UiButton>
    </div>
  </main>

  <template v-else>
    <EditorShell
      :title="title"
      :meta="sizeText"
      :export-disabled="!store.previewReady"
      :inert="exportOpen"
      @export="openExport"
    >
      <template #preview="{ compact }"><PreviewStage :compact="compact" /></template>
      <template #timeline="{ compact }"><Timeline :compact="compact" /></template>
      <template #inspector="{ compact }"><InspectorPanel :compact="compact" /></template>
    </EditorShell>
    <ExportDialog :open="exportOpen" v-model:busy="exporting" @close="exportOpen = false" />
  </template>
</template>

<style scoped>
.error-screen {
  width: 100vw;
  height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--bg-canvas);
}
.error-card {
  max-width: 480px;
  padding: 22px 24px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 14px;
  background: var(--bg-surface);
  border: 1px solid var(--danger-border);
  border-radius: var(--radius-2xl);
}
.error-icon {
  color: var(--danger-text);
}
.error-text {
  margin: 0;
  padding: 10px 12px;
  width: 100%;
  background: var(--danger-bg);
  border-radius: var(--radius-md);
  color: var(--danger-text);
  font-size: 12px;
  line-height: 1.5;
  user-select: text;
  word-break: break-all;
}
</style>
