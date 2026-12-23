<script setup lang="ts">
// 更新小窗（画板 7–11）：发现新版本、下载中、已下载好、失败。关掉窗口不取消下载。
// 高度随内容变：量出来交给主进程调窗口。
import { computed, nextTick, onMounted, onUnmounted, ref, shallowRef, watch } from 'vue'
import type { UpdateBusy } from '@shared/appWindows'
import type { UpdateSnapshot } from '@shared/update'
import { dialogView, formatBytes, type DialogView } from '@shared/updateUi'
import UiButton from '../components/ui/UiButton.vue'
import UiIcon from '../components/ui/UiIcon.vue'
import UiTitleBar from '../components/ui/UiTitleBar.vue'
import ReleaseNotes from '../components/update/ReleaseNotes'
import { t } from '../i18n'

/** 说明区超过这个高度就在里面滚动。设计稿写 168，但那样整窗 391px，超过窗口上限 380 */
const NOTES_MAX = 156

const api = window.api
const snap = shallowRef<UpdateSnapshot | null>(null)
const view = shallowRef<DialogView | null>(null)
const busy = ref<UpdateBusy>(null)
/** 「重启并更新」没能开始的原因（录制 / 导出之外的） */
const installError = ref('')
const root = ref<HTMLElement | null>(null)
const notes = ref<HTMLElement | null>(null)
const scrollable = ref(false)

const notesSource = computed(() => snap.value?.release?.notes.trim() ?? '')

function apply(s: UpdateSnapshot): void {
  snap.value = s
  const next = dialogView(s.state)
  if (next === 'keep') return
  if (next === null) {
    // 跳过了这个版本等：没有可显示的了
    if (view.value) void api.appWindows.close()
    return
  }
  if (next.kind !== view.value?.kind) installError.value = ''
  view.value = next
}

async function install(): Promise<void> {
  installError.value = ''
  const r = await api.update.install()
  if (r.ok) return
  if (r.busy) busy.value = await api.update.getBusy()
  else installError.value = r.message
}
const download = (): void => void api.update.download()
const close = (): void => void api.appWindows.close()
const openPage = (): void => void api.update.openRelease()
function skip(): void {
  if (view.value) void api.update.skip(view.value.version)
}

const errorText = computed(() => {
  const v = view.value
  if (v?.kind !== 'error') return null
  const version = v.version
  switch (v.variant) {
    case 'verify':
      return {
        title: t('安装包校验失败'),
        sub: t('{version} 安装包完整性异常', { version }),
        body: t('文件校验未通过，损坏的安装包已自动删除。请重新下载，或前往下载页手动安装。')
      }
    case 'permission':
      return {
        title: t('无法自动安装更新'),
        sub: t('缺少替换当前应用的写入权限'),
        body: t('当前账户没有权限修改应用所在目录。请使用管理员账户安装，或前往下载页手动安装 {version}。', { version })
      }
    case 'dmg':
      return {
        title: t('无法在此位置更新'),
        sub: t('应用正在只读磁盘映像中运行'),
        body: t('请先将 ScreenRecording 拖入「应用程序」文件夹，退出并从「应用程序」重新打开后再更新。')
      }
    default:
      return {
        title: t('下载失败'),
        sub: t('未能完成 {version} 安装包下载', { version }),
        body: v.variant === 'network' ? t('网络连接已断开，请检查网络后重试，或前往下载页手动安装。') : v.message
      }
  }
})

/** 没有按钮获得焦点时，回车触发的默认主按钮 */
function primary(): void {
  const v = view.value
  if (v?.kind === 'available') download()
  else if (v?.kind === 'ready' && !busy.value) void install()
  else if (v?.kind === 'error') {
    if (v.variant === 'dmg') close()
    else if (v.variant !== 'permission') download()
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    close()
  } else if (e.key === 'Enter') {
    if (e.repeat || (e.target instanceof Element && e.target.closest('button, a'))) return
    e.preventDefault()
    primary()
  } else if (e.key === 'Tab') {
    // 焦点在窗口内循环
    const items = [...(root.value?.querySelectorAll<HTMLElement>('button:not(:disabled), a[href], [tabindex="0"]') ?? [])]
    if (!items.length) return
    const i = items.indexOf(document.activeElement as HTMLElement)
    const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : i < 0 || i === items.length - 1 ? 0 : i + 1
    e.preventDefault()
    items[next].focus()
  }
}

function reportHeight(): void {
  if (root.value) void api.appWindows.setHeight(root.value.offsetHeight)
}
function measureNotes(): void {
  scrollable.value = !!notes.value && notes.value.scrollHeight > NOTES_MAX
}
watch(
  [view, notesSource],
  async () => {
    await nextTick()
    measureNotes()
  },
  { flush: 'post' }
)

let observer: ResizeObserver | null = null
const off: (() => void)[] = []
onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  off.push(api.update.onState(apply), api.update.onBusy((b) => (busy.value = b)))
  busy.value = await api.update.getBusy()
  apply(await api.update.getState())
  await nextTick()
  measureNotes()
  await nextTick()
  if (root.value) {
    observer = new ResizeObserver(reportHeight)
    observer.observe(root.value)
  }
  // 先把高度定好再显示
  if (root.value) await api.appWindows.setHeight(root.value.offsetHeight)
  await api.appWindows.ready()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  observer?.disconnect()
  off.forEach((f) => f())
})
</script>

<template>
  <div class="backdrop" />
  <div ref="root" class="upd">
    <UiTitleBar :title="t('应用更新', { ctx: 'title' })" />
    <main v-if="view && snap" :key="view.kind" class="body" :data-view="view.kind">
      <template v-if="view.kind === 'available'">
        <div class="top">
          <span class="badge accent"><UiIcon name="download" :size="16" /></span>
          <div>
            <h1>{{ t('发现新版本 {version}', { version: view.version, ctx: 'title' }) }}</h1>
            <p class="sub">{{ t('当前版本 {version}', { version: snap.current }) }}</p>
          </div>
        </div>
        <div :class="['notes', { scrollable }]">
          <h2>{{ t('更新说明') }}</h2>
          <div
            ref="notes"
            class="notes-scroll"
            :tabindex="scrollable ? 0 : undefined"
            :role="scrollable ? 'region' : undefined"
            :aria-label="scrollable ? t('更新说明') : undefined"
          >
            <ReleaseNotes v-if="notesSource" :source="notesSource" />
            <p v-else class="empty">{{ t('暂无更新说明') }}</p>
          </div>
        </div>
        <footer>
          <UiButton id="skip" @click="skip">{{ t('跳过此版本') }}</UiButton>
          <UiButton id="download" variant="primary" @click="download">
            <UiIcon name="download" :size="14" />{{ t('下载') }}
          </UiButton>
        </footer>
      </template>

      <template v-else-if="view.kind === 'downloading'">
        <div class="dl-head">
          <h1>{{ t('正在下载 {version}', { version: view.version }) }}</h1>
          <span v-if="view.percent !== null" class="percent mono">{{ view.percent }}%</span>
          <UiIcon v-else name="loader-circle" :size="16" spin class="spinner" />
        </div>
        <div class="dl">
          <div
            class="track"
            role="progressbar"
            :aria-label="t('正在下载 {version}', { version: view.version })"
            aria-valuemin="0"
            aria-valuemax="100"
            :aria-valuenow="view.percent ?? undefined"
          >
            <div v-if="view.percent !== null" class="fill" :style="{ width: `${view.percent}%` }" />
            <div v-else class="fill unknown" />
          </div>
          <div class="meta">
            <template v-if="view.percent !== null">
              <span class="mono">{{ view.bytes > 0 ? `${formatBytes(view.speed)}/s` : t('正在连接…') }}</span>
              <span class="mono">{{ formatBytes(view.bytes) }} / {{ formatBytes(view.total) }}</span>
            </template>
            <template v-else>
              <span>{{ view.bytes > 0 ? t('正在获取文件大小…') : t('正在连接…') }}</span>
              <span v-if="view.bytes > 0" class="mono">{{ t('已下载 {size}', { size: formatBytes(view.bytes) }) }}</span>
            </template>
          </div>
        </div>
        <footer>
          <UiButton id="cancel" @click="api.update.cancel()">{{ t('取消') }}</UiButton>
        </footer>
      </template>

      <template v-else-if="view.kind === 'ready'">
        <div class="top">
          <span class="badge success"><UiIcon name="check" :size="18" /></span>
          <div>
            <h1>{{ t('{version} 已下载完成', { version: view.version }) }}</h1>
            <p class="sub">{{ t('重启应用即可完成安装') }}</p>
          </div>
        </div>
        <div v-if="busy" id="busy" class="box warning" role="status">
          <UiIcon name="circle-alert" :size="14" />
          <span>{{
            busy === 'recording'
              ? t('当前正在录制，请停止录制后再重启更新')
              : t('当前正在导出视频，请等待导出完成后再重启更新')
          }}</span>
        </div>
        <div v-else-if="installError" id="install-error" class="box danger" role="alert">{{ installError }}</div>
        <footer>
          <UiButton id="later" @click="close">{{ t('稍后') }}</UiButton>
          <UiButton id="restart" variant="primary" :disabled="busy !== null" @click="install">{{ t('重启并更新') }}</UiButton>
        </footer>
      </template>

      <template v-else-if="errorText">
        <div class="top">
          <span class="badge danger"><UiIcon name="circle-alert" :size="18" /></span>
          <div>
            <h1>{{ errorText.title }}</h1>
            <p class="sub">{{ errorText.sub }}</p>
          </div>
        </div>
        <div class="box danger" role="alert">{{ errorText.body }}</div>
        <footer v-if="view.variant === 'permission'">
          <UiButton id="close" @click="close">{{ t('关闭') }}</UiButton>
          <UiButton id="open-page" variant="primary" @click="openPage">
            <UiIcon name="external-link" :size="13" />{{ t('打开下载页') }}
          </UiButton>
        </footer>
        <footer v-else>
          <UiButton id="open-page" @click="openPage"><UiIcon name="external-link" :size="13" />{{ t('打开下载页') }}</UiButton>
          <UiButton v-if="view.variant === 'dmg'" id="got-it" variant="primary" @click="close">{{ t('我知道了') }}</UiButton>
          <UiButton v-else id="retry" variant="primary" @click="download">
            {{ view.variant === 'verify' ? t('重新下载') : t('重试') }}
          </UiButton>
        </footer>
      </template>
    </main>
  </div>
</template>

<style scoped>
.backdrop {
  position: fixed;
  inset: 0;
  z-index: -1;
  background: var(--bg-surface);
}
.upd {
  display: flex;
  flex-direction: column;
  animation: win-in 200ms var(--ease-out);
}
.body {
  padding: 18px 20px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  animation: state-in 180ms ease-out;
}
h1,
h2,
p {
  margin: 0;
}
h1 {
  font-size: 15px;
  font-weight: 600;
  line-height: 1.35;
}
.sub {
  margin-top: 2px;
  color: var(--text-secondary);
}
.top {
  display: flex;
  align-items: center;
  gap: 12px;
}
.badge {
  width: 34px;
  height: 34px;
  flex-shrink: 0;
  border-radius: var(--radius-pill);
  display: inline-flex;
  align-items: center;
  justify-content: center;
}
.badge.accent {
  background: var(--accent-soft);
  color: var(--accent-icon);
}
.badge.success {
  background: var(--success-bg);
  color: var(--success-text);
}
.badge.danger {
  background: var(--danger-bg);
  color: var(--danger-text);
}
.notes {
  background: var(--bg-subtle);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.notes.scrollable {
  padding: 12px 6px 10px 14px;
}
.notes h2 {
  font-size: 12px;
  font-weight: 600;
}
.notes-scroll {
  max-height: 156px;
  overflow-y: auto;
  overflow-x: hidden;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  user-select: text;
}
.scrollable .notes-scroll {
  padding-right: 8px;
}
.notes-scroll::-webkit-scrollbar {
  width: 6px;
}
.notes-scroll::-webkit-scrollbar-track {
  background: var(--bg-muted);
  border-radius: var(--radius-pill);
}
.notes-scroll::-webkit-scrollbar-thumb {
  background: var(--border-strong);
  border: 1px solid var(--bg-muted);
  border-radius: var(--radius-pill);
}
.notes :deep(.release-notes) {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.notes :deep(p),
.notes :deep(ul) {
  margin: 0;
}
.notes :deep(ul) {
  list-style: none;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.notes :deep(li) {
  display: flex;
  align-items: flex-start;
  gap: 8px;
}
.notes :deep(li > span:last-child) {
  min-width: 0;
}
.notes :deep(.rn-dot) {
  width: 5px;
  height: 5px;
  margin-top: 6px;
  flex-shrink: 0;
  border-radius: 50%;
  background: var(--border-strong);
}
.notes :deep(.rn-heading) {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-primary);
}
.notes :deep(code) {
  font-family: var(--font-mono);
  font-size: 11px;
}
.notes :deep(a) {
  color: var(--accent-text);
  cursor: pointer;
}
.dl-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.percent {
  font-size: 14px;
  font-weight: 600;
  color: var(--accent-text);
}
.spinner {
  color: var(--accent-icon);
}
.dl {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.track {
  position: relative;
  height: 8px;
  border-radius: var(--radius-pill);
  background: var(--bg-muted);
  overflow: hidden;
}
.fill {
  height: 100%;
  border-radius: var(--radius-pill);
  background: var(--slider-fill);
  transition: width 120ms ease-out;
}
.fill.unknown {
  width: 34%;
  margin-left: 28%;
  animation: slide 1400ms ease-out infinite alternate;
}
.meta {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  color: var(--text-secondary);
}
.box {
  border: 1px solid;
  border-radius: var(--radius-md);
  padding: 10px 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.box.warning {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 12px;
  background: var(--warning-bg);
  border-color: var(--warning-border);
  color: var(--warning-text);
}
.box.warning :deep(.ui-icon) {
  margin-top: 2px;
}
.box.danger {
  background: var(--danger-bg);
  border-color: var(--danger-border);
  color: var(--danger-text);
}
footer {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  padding-top: 2px;
}
@keyframes win-in {
  from {
    opacity: 0;
    transform: scale(0.96);
  }
}
@keyframes state-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
}
@keyframes slide {
  from {
    margin-left: 0;
  }
  to {
    margin-left: 66%;
  }
}
</style>
