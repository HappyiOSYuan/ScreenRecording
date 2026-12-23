<script setup lang="ts">
// 设置窗口（画板 1–6）：语言、通知、应用更新。改了立即生效并保存。
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import type { LangSetting } from '@shared/i18n/core'
import type { NotifyPrefs, NotifySnapshot } from '@shared/notify'
import type { UpdatePrefs, UpdateSnapshot } from '@shared/update'
import { checkedAt, versionRow } from '@shared/updateUi'
import UiButton from '../components/ui/UiButton.vue'
import UiIcon from '../components/ui/UiIcon.vue'
import UiSegmented from '../components/ui/UiSegmented.vue'
import UiSwitch from '../components/ui/UiSwitch.vue'
import UiTitleBar from '../components/ui/UiTitleBar.vue'
import { getLang, t } from '../i18n'

const api = window.api
const langSetting = ref<LangSetting>(api.lang.initial.setting)
const update = ref<UpdateSnapshot | null>(null)
const notify = ref<NotifySnapshot | null>(null)
/** 「刚刚」过一分钟要变成时刻 */
const now = ref(Date.now())

const language = computed<LangSetting>({
  get: () => langSetting.value,
  set: (v) => {
    langSetting.value = v
    void api.lang.set(v)
  }
})
const languages = computed<{ value: LangSetting; label: string }[]>(() => [
  { value: 'system', label: t('跟随系统') },
  { value: 'zh', label: '简体中文' }, // i18n-ignore: 语言名用它自己的文字
  { value: 'en', label: 'English' }
])

const notices = computed<{ key: keyof NotifyPrefs; label: string }[]>(() => [
  { key: 'exportDone', label: t('导出完成或失败') },
  { key: 'newVersion', label: t('发现新版本') },
  { key: 'recordingInterrupted', label: t('录制意外中断') }
])
function setNotice(key: keyof NotifyPrefs, on: boolean): void {
  void api.notify.setPrefs({ [key]: on })
}
/** 系统不告诉应用有没有通知授权：只在不支持、或最近一次弹出失败时提示 */
const notifyWarning = computed<'unsupported' | 'failed' | null>(() => {
  const n = notify.value
  if (!n) return null
  if (!n.supported) return 'unsupported'
  return n.lastError ? 'failed' : null
})

const row = computed(() => (update.value ? versionRow(update.value) : null))
const lastChecked = computed(() => {
  if (row.value?.checking) return t('正在连接更新服务器…')
  const c = checkedAt(update.value?.lastCheckedAt ?? 0, now.value, getLang() === 'en' ? 'en-US' : 'zh-CN')
  if (c.kind === 'never') return t('尚未检查更新')
  const time = c.kind === 'just-now' ? t('刚刚') : c.kind === 'today' ? t('今天 {time}', { time: c.time }) : `${c.date} ${c.time}`
  return t('上次检查：{time}', { time })
})

function setUpdatePref(patch: Partial<UpdatePrefs>): void {
  void api.update.setPrefs(patch)
}
const downloadModes = computed<{ value: 'auto' | 'notify'; label: string }[]>(() => [
  { value: 'auto', label: t('自动下载') },
  { value: 'notify', label: t('只提醒') }
])
const downloadMode = computed<'auto' | 'notify'>({
  get: () => (update.value?.prefs.autoDownload ? 'auto' : 'notify'),
  set: (v) => setUpdatePref({ autoDownload: v === 'auto' })
})

const check = (): void => void api.update.check()
const view = (): void => void api.appWindows.open('update')
/** 跳过的版本：手动检查不受「跳过」影响，查到了再开小窗 */
async function viewSkipped(): Promise<void> {
  await api.update.check()
  const state = (await api.update.getState()).state.kind
  if (state !== 'up-to-date' && state !== 'idle') await api.appWindows.open('update')
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') void api.appWindows.close()
}
const refreshNotify = async (): Promise<void> => {
  notify.value = await api.notify.getState()
}

let timer: ReturnType<typeof setInterval> | undefined
const off: (() => void)[] = []
onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('focus', refreshNotify)
  off.push(
    api.lang.onState((s) => (langSetting.value = s.setting)),
    api.update.onState((s) => {
      update.value = s
      now.value = Date.now()
    }),
    api.notify.onState((s) => (notify.value = s))
  )
  timer = setInterval(() => (now.value = Date.now()), 15_000)
  update.value = await api.update.getState()
  await refreshNotify()
  await nextTick()
  await api.appWindows.ready()
})
onUnmounted(() => {
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('focus', refreshNotify)
  clearInterval(timer)
  off.forEach((f) => f())
})
</script>

<template>
  <div class="settings">
    <UiTitleBar :title="t('设置')" />
    <main v-if="update && notify && row" class="body">
      <section class="group">
        <h2>{{ t('语言') }}</h2>
        <div class="card">
          <div class="row lang">
            <UiSegmented v-model="language" class="full" :options="languages" :label="t('语言')" />
          </div>
        </div>
      </section>

      <section class="group">
        <h2>{{ t('通知') }}</h2>
        <div class="card">
          <div v-if="notifyWarning" id="notify-warning" class="strip warning">
            <span class="strip-text">
              <UiIcon name="circle-alert" :size="14" />
              <span>{{
                notifyWarning === 'failed'
                  ? t('上次通知没能弹出，请检查系统的通知设置')
                  : t('当前系统不支持通知，以下提醒将无法显示')
              }}</span>
            </span>
            <UiButton v-if="notifyWarning === 'failed'" size="sm" @click="api.notify.openSettings()">
              <UiIcon name="external-link" :size="12" />{{ t('打开系统设置') }}
            </UiButton>
          </div>
          <div v-for="n in notices" :key="n.key" class="row">
            <span class="label">{{ n.label }}</span>
            <UiSwitch
              :id="`notify-${n.key}`"
              :model-value="notify.prefs[n.key]"
              :label="n.label"
              @update:model-value="setNotice(n.key, $event)"
            />
          </div>
        </div>
      </section>

      <section class="group">
        <h2>{{ t('应用更新') }}</h2>
        <div class="card">
          <div class="row version">
            <div class="version-text">
              <div class="version-head">
                <span class="label">{{ t('当前版本') }}</span>
                <span class="number mono">{{ update.current }}</span>
                <span v-if="row.pill?.kind === 'latest'" class="pill success">
                  <UiIcon name="check" :size="12" />{{ t('已是最新') }}
                </span>
                <span v-else-if="row.pill" class="pill accent">{{ t('有新版本 {version}', { version: row.pill.version }) }}</span>
              </div>
              <div id="last-checked" class="sub">{{ lastChecked }}</div>
            </div>
            <UiButton v-if="row.button === 'view'" id="view-update" variant="primary" @click="view">{{ t('查看更新') }}</UiButton>
            <UiButton v-else id="check-update" :disabled="row.button === 'checking' || !update.enabled" @click="check">
              <template v-if="row.button === 'checking'">
                <UiIcon name="loader-circle" :size="13" spin />{{ t('正在检查…') }}
              </template>
              <template v-else>{{ row.button === 'retry' ? t('重试') : t('检查更新') }}</template>
            </UiButton>
          </div>
          <div v-if="row.strip?.kind === 'failed'" id="check-failed" class="strip danger" role="alert">
            <span class="strip-text">
              <UiIcon name="circle-alert" :size="14" />
              <span>{{ row.strip.network ? t('无法连接 GitHub，请检查网络后重试') : row.strip.message }}</span>
            </span>
          </div>
          <div v-else-if="row.strip" id="skipped" class="strip subtle">
            <span>{{ t('已跳过 {version}，不再自动提醒此版本', { version: row.strip.version }) }}</span>
            <UiButton id="view-skipped" size="sm" @click="viewSkipped">{{ t('查看更新') }}</UiButton>
          </div>
          <div class="row">
            <span class="label">{{ t('自动检查更新') }}</span>
            <UiSwitch
              id="auto-check"
              :model-value="update.prefs.autoCheck"
              :label="t('自动检查更新')"
              @update:model-value="setUpdatePref({ autoCheck: $event })"
            />
          </div>
          <div class="stack">
            <div class="stack-head">
              <span :class="['label', { off: !update.prefs.autoCheck }]">{{ t('有新版本时') }}</span>
              <span v-if="!update.prefs.autoCheck" class="sub">{{ t('开启自动检查后生效') }}</span>
            </div>
            <UiSegmented
              id="download-mode"
              v-model="downloadMode"
              :options="downloadModes"
              :label="t('有新版本时')"
              :disabled="!update.prefs.autoCheck"
            />
          </div>
          <div class="row">
            <span class="label">{{ t('退出时自动安装') }}</span>
            <UiSwitch
              id="install-on-quit"
              :model-value="update.prefs.installOnQuit"
              :label="t('退出时自动安装')"
              @update:model-value="setUpdatePref({ installOnQuit: $event })"
            />
          </div>
        </div>
      </section>
    </main>
  </div>
</template>

<style scoped>
.settings {
  height: 100vh;
  display: flex;
  flex-direction: column;
  background: var(--bg-canvas);
}
.body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px 20px 16px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.group {
  display: flex;
  flex-direction: column;
  flex-shrink: 0;
  gap: 5px;
}
h2 {
  margin: 0;
  padding-left: 2px;
  font-size: 12px;
  line-height: 1.45;
  font-weight: 600;
  color: var(--text-secondary);
}
.card {
  background: var(--bg-surface);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.card > * + * {
  border-top: 1px solid var(--border-default);
}
.row {
  min-height: 40px;
  padding: 8px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.row.lang {
  padding: 8px 10px;
}
.row.version {
  min-height: 52px;
  padding: 9px 14px;
}
.full {
  flex: 1;
}
.settings :deep(.ui-seg) {
  gap: 2px;
}
.settings :deep(.ui-seg .item:focus-visible) {
  outline-offset: 1px;
}
.label {
  font-size: 12px;
  font-weight: 500;
}
.label.off {
  color: var(--disabled-text);
}
.sub {
  margin-top: 2px;
  font-size: 11px;
  color: var(--text-secondary);
}
.version-text {
  min-width: 0;
}
.version-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.number {
  font-size: 13px;
  font-weight: 600;
}
.pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 20px;
  padding: 0 8px;
  border: 1px solid;
  border-radius: var(--radius-pill);
  font-size: 11px;
  font-weight: 600;
  white-space: nowrap;
}
.pill.success {
  background: var(--success-bg);
  border-color: var(--success-border);
  color: var(--success-text);
}
.pill.accent {
  background: var(--accent-soft);
  border-color: var(--accent-border);
  color: var(--accent-ink);
}
.stack {
  padding: 9px 14px 10px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.stack-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
}
.stack-head .sub {
  margin-top: 0;
}
.strip {
  min-height: 36px;
  padding: 4px 14px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  animation: strip-in 180ms ease-out;
}
.strip-text {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.strip.danger {
  background: var(--danger-bg);
  color: var(--danger-text);
}
.strip.warning {
  background: var(--warning-bg);
  color: var(--warning-text);
}
.strip.subtle {
  background: var(--bg-subtle);
  color: var(--text-secondary);
}
@keyframes strip-in {
  from {
    opacity: 0;
    transform: translateY(-4px);
  }
}
</style>
