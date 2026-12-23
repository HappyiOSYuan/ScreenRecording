<script setup lang="ts">
// 权限引导（画板 17、18）：屏幕录制（必需）、辅助功能（自动缩放）、麦克风（可选）。
// 窗口获得焦点时重新查询；屏幕录制未开时「开始录制」禁用。
import { t } from '../i18n'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { PermissionKind, PermissionStatus } from '@shared/ipc'
import UiButton from '../components/ui/UiButton.vue'
import UiIcon, { type UiIconName } from '../components/ui/UiIcon.vue'

const status = ref<PermissionStatus | null>(null)

interface Row {
  kind: PermissionKind
  name: string
  tag: string
  desc: string
  icon: UiIconName
}

// Windows 没有「屏幕录制」「辅助功能」权限：只显示麦克风，也不拦录制
const isWin = window.api.platform === 'win32'

const allRows = computed<Row[]>(() => [
  { kind: 'screen', name: t('屏幕录制'), tag: t('必需'), desc: t('用于捕获整个屏幕或选定窗口的画面内容。'), icon: 'monitor' },
  {
    kind: 'accessibility',
    name: t('辅助功能'),
    tag: t('自动缩放'),
    desc: t('用于记录点击位置，生成操作处的自动缩放与点击涟漪。'),
    icon: 'mouse-pointer-2'
  },
  { kind: 'microphone', name: t('麦克风'), tag: t('可选'), desc: t('用于在录屏时同步录制麦克风声音。'), icon: 'mic' }
])

const rows = computed<Row[]>(() => (isWin ? allRows.value.filter((r) => r.kind === 'microphone') : allRows.value))

function granted(kind: PermissionKind): boolean {
  const s = status.value
  if (!s) return false
  return kind === 'microphone' ? s.microphone === 'granted' : s[kind]
}

const screenOk = computed(() => isWin || granted('screen'))
const accessibilityOk = computed(() => isWin || granted('accessibility'))

async function refresh(): Promise<void> {
  try {
    status.value = await window.api.recorder.permissions()
  } catch {
    // 查不到时保持上一次的状态
  }
}

async function openSettings(kind: PermissionKind): Promise<void> {
  // 先请求一次：系统才会把本应用列进对应的隐私列表
  try {
    status.value = await window.api.recorder.requestPermission(kind)
  } catch {
    // 请求失败不影响打开系统设置
  }
  await window.api.recorder.openSettings(kind)
}

function startRecording(): void {
  if (!screenOk.value) return
  void window.api.permissions.start()
}

onMounted(() => {
  void refresh()
  window.addEventListener('focus', refresh)
})
onUnmounted(() => window.removeEventListener('focus', refresh))
</script>

<template>
  <main class="body">
    <div class="intro">
      <h1>{{ t('开启系统权限') }}</h1>
      <p>{{ t('权限仅用于本地录制画面、记录点击生成缩放和录制人声。') }}</p>
    </div>

    <ul class="list">
      <li
        v-for="r in rows"
        :id="`perm-${r.kind}`"
        :key="r.kind"
        :class="['row', { alert: r.kind === 'screen' && status && !screenOk }]"
        :data-granted="status ? granted(r.kind) : undefined"
      >
        <div class="left">
          <span
            :class="[
              'icon-box',
              { muted: r.kind === 'microphone' && !granted(r.kind), danger: r.kind === 'screen' && status && !screenOk }
            ]"
          >
            <UiIcon :name="r.icon" :size="18" />
          </span>
          <div>
            <div class="name-line">
              <span>{{ r.name }}</span>
              <span :class="['tag', { req: r.kind === 'screen', missing: r.kind === 'screen' && status && !screenOk }]">{{
                r.tag
              }}</span>
            </div>
            <div class="desc">{{ r.desc }}</div>
            <div v-if="r.kind === 'accessibility' && status && !accessibilityOk" id="perm-accessibility-hint" class="desc">
              {{ t('如果系统设置里已经打开，请先删除 ScreenRecording，再重新添加。') }}
            </div>
          </div>
        </div>

        <span v-if="granted(r.kind)" class="perm-status ok">
          <UiIcon name="check" :size="13" />
          <span>{{ t('已开启') }}</span>
        </span>
        <div v-else-if="status" class="action-col">
          <span :class="['perm-status', r.kind === 'screen' ? 'err' : r.kind === 'accessibility' ? 'warn' : 'opt']">
            <UiIcon v-if="r.kind !== 'microphone'" name="circle-alert" :size="12" />
            <span>{{ t('未开启') }}</span>
          </span>
          <UiButton
            :variant="r.kind === 'screen' || (r.kind === 'accessibility' && screenOk) ? 'primary' : 'secondary'"
            size="sm"
            @click="openSettings(r.kind)"
          >
            <UiIcon name="external-link" :size="12" />
            <span>{{ t('打开系统设置') }}</span>
          </UiButton>
        </div>
      </li>
    </ul>

    <div class="footer">
      <span v-if="status && !screenOk" class="note danger">{{ t('需先开启「屏幕录制」权限') }}</span>
      <span v-else-if="status && !accessibilityOk" class="note">{{ t('未开启辅助功能时将不自动生成缩放') }}</span>
      <span v-else class="note" />
      <UiButton id="perm-start" variant="primary" :disabled="!screenOk" @click="startRecording">{{ t('开始录制') }}</UiButton>
    </div>
  </main>
</template>

<style scoped>
.body {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 22px 26px;
  min-height: 100vh;
  background: var(--bg-surface);
}
.intro h1 {
  margin: 0 0 4px;
  font-size: 17px;
  line-height: 1.35;
  font-weight: 600;
  color: var(--text-primary);
}
.intro p {
  margin: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.list {
  list-style: none;
  margin: 0;
  padding: 0;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  overflow: hidden;
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 16px;
  background: var(--bg-surface);
}
.row + .row {
  border-top: 1px solid var(--border-default);
}
.row.alert {
  background: color-mix(in srgb, var(--danger-bg) 35%, var(--bg-surface));
}
.left {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}
.icon-box {
  width: 34px;
  height: 34px;
  border-radius: var(--radius-md);
  background: var(--accent-soft);
  color: var(--accent-icon);
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}
.icon-box.muted {
  background: var(--bg-muted);
  color: var(--text-secondary);
}
.icon-box.danger {
  background: var(--danger-bg);
  color: var(--record-red);
}
.name-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-primary);
}
.tag {
  padding: 1px 7px;
  border-radius: 4px;
  background: var(--bg-muted);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
}
.tag.req {
  background: var(--accent-soft);
  color: var(--accent-ink);
}
.tag.missing {
  background: var(--danger-bg);
  color: var(--danger-text);
}
.desc {
  margin-top: 2px;
  font-size: 12px;
  color: var(--text-secondary);
}
.perm-status {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  font-weight: 500;
  white-space: nowrap;
}
.perm-status.ok {
  gap: 5px;
  padding: 5px 10px;
  border-radius: 7px;
  background: var(--success-bg);
  color: var(--success-text);
  font-size: 12px;
  flex-shrink: 0;
}
.perm-status.warn {
  color: var(--warning-text);
}
.perm-status.err {
  color: var(--danger-text);
  font-weight: 600;
}
.perm-status.opt {
  color: var(--text-secondary);
  font-weight: 400;
}
.action-col {
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 6px;
  flex-shrink: 0;
}
.footer {
  /* 提示行不显示时窗口有少量余量：按钮行仍贴底 */
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 2px;
}
.note {
  font-size: 12px;
  color: var(--text-secondary);
}
.note.danger {
  color: var(--danger-text);
  font-weight: 500;
}
</style>
