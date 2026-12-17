<script setup lang="ts">
// 控制条（横排长条：录制前 / 录制中原地变「停止」；录制出错卡）。同一个窗口，按状态换形态，
// 内容尺寸通过 api.hud.setLayout 报告给主进程，由主进程摆放窗口。
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { DisplayInfo, HudMode, PermissionStatus, RecorderStateInfo, WindowInfo } from '@shared/ipc'
import ErrorCard from '../components/hud/ErrorCard.vue'
import WindowDrawer from '../components/hud/WindowDrawer.vue'
import HudToolbar from '../components/hud/HudToolbar.vue'
import MicNotice from '../components/hud/MicNotice.vue'

const params = new URLSearchParams(location.search)
// 测试用：主进程在开发版里传入纯色，窗口铺满该颜色，便于检测它有没有被录进画面
const testColor = params.get('testColor')

const displays = ref<DisplayInfo[]>([])
const windows = ref<WindowInfo[]>([])
const degraded = ref(false)
const source = ref<'display' | 'window'>('display')
const windowId = ref<number | null>(null)
const mic = ref(true)
const micName = ref('麦克风')
const perms = ref<PermissionStatus | null>(null)
const info = ref<RecorderStateInfo>({ state: 'idle', sessionDir: null, startedAt: null, error: null })
const starting = ref(false)
const micNote = ref(false)
const errorDismissed = ref(false)
const elapsed = ref(0)
const stageEl = ref<HTMLElement | null>(null)

let timer: ReturnType<typeof setInterval> | undefined
let observer: ResizeObserver | undefined
const offs: (() => void)[] = []

const mode = computed<HudMode>(() => {
  const s = info.value.state
  if (s === 'recording' || s === 'stopping') return 'recording'
  if (s === 'error' && !errorDismissed.value) return 'error'
  return 'card'
})

/** 长条的阶段：倒计时 / 启动中仍算录制前（长条原样不动） */
const phase = computed<'idle' | 'recording' | 'stopping'>(() =>
  info.value.state === 'recording' ? 'recording' : info.value.state === 'stopping' ? 'stopping' : 'idle'
)
// 选定窗口后面板收起（panelOpen=false），再点「选择窗口」按钮重新展开
const panelOpen = ref(true)
const drawerOpen = computed(() => mode.value === 'card' && source.value === 'window' && panelOpen.value)
/** 「选择窗口」按钮上显示的所选窗口的 App 名；面板收起后才用（展开时保持原文案无妨，也一并显示） */
const windowLabel = computed(() =>
  source.value === 'window' ? (windows.value.find((w) => w.id === windowId.value)?.appName ?? '') : ''
)
// 窗口面板有内容可显示：读不到列表时显示提示；列表为空且没降级则不展开
const panelVisible = computed(() => drawerOpen.value && (degraded.value || windows.value.length > 0))
const micUnauthorized = computed(() => perms.value?.microphone === 'denied' || perms.value?.microphone === 'restricted')
const showMicNotice = computed(() => mode.value === 'card' && (micNote.value || micUnauthorized.value))
const screenMissing = computed(() => window.api.platform !== 'win32' && perms.value !== null && !perms.value.screen)
const canStart = computed(() => (source.value === 'display' ? displays.value.length > 0 : windowId.value !== null))

/** 把录制程序的原始错误译成人话；原始信息已由主进程写日志 */
function errorReason(raw: string): string {
  if (/-3805/.test(raw)) return '系统中断了录制'
  if (/window closed|窗口.*关闭/i.test(raw)) return '被录制的窗口已关闭'
  return '录制程序出错'
}

// 会话目录还在 = 录到了内容（录到不足 1 秒的主进程已删掉目录）
const errorText = computed(() => {
  const reason = errorReason(info.value.error ?? '')
  return info.value.sessionDir ? `录制中断：${reason}，已保存之前的内容` : `录制没能开始：${reason}`
})

// ---- 数据 ----

async function refreshSources(): Promise<void> {
  try {
    const r = await window.api.recorder.listSources()
    displays.value = r.displays
    windows.value = r.windows
    degraded.value = r.degraded === true
    if (windowId.value === null || !r.windows.some((w) => w.id === windowId.value)) {
      windowId.value = r.windows[0]?.id ?? null
    }
  } catch {
    // 读取失败时保留旧列表；开始录制时录制程序会给出真正的错误
  }
}

async function refreshPermissions(): Promise<void> {
  try {
    perms.value = await window.api.recorder.permissions()
  } catch {
    // 查不到时按「未知」处理：不禁用按钮
  }
}

async function refreshMicName(): Promise<void> {
  try {
    const named = perms.value?.micName?.trim()
    if (named) {
      micName.value = named
      return
    }
    const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
    const def = inputs.find((d) => d.deviceId === 'default') ?? inputs[0]
    micName.value = (def?.label ?? '').replace(/^(默认|Default)\s*[-–—]\s*/, '').trim() || '麦克风'
  } catch {
    micName.value = '麦克风'
  }
}

let lastRefresh = 0
function refreshAll(): void {
  const now = Date.now()
  if (now - lastRefresh < 400) return
  lastRefresh = now
  // 只在空闲的录制前卡片请求列表；倒计时、录制中、出错卡不请求（录制中再跑 list 会打断录制）
  if (mode.value === 'card') void refreshSources()
  void refreshPermissions().then(refreshMicName)
}

function onVisibility(): void {
  if (document.visibilityState === 'visible') refreshAll()
}

// ---- 操作 ----

function confirmWindow(id: number): void {
  windowId.value = id
  panelOpen.value = false
  // 面板收起后焦点回到「选择窗口」按钮，键盘用户可继续操作
  void nextTick(() => document.getElementById('source-window')?.focus())
}

function chooseSource(next: 'display' | 'window'): void {
  if (next === 'window' && source.value === 'window') {
    // 已在窗口模式：再点按钮展开 / 收起面板
    panelOpen.value = !panelOpen.value
    return
  }
  source.value = next
  panelOpen.value = true
  if (next === 'window' && windowId.value === null) windowId.value = windows.value[0]?.id ?? null
}

async function start(): Promise<void> {
  if (mode.value !== 'card' || !canStart.value || starting.value || info.value.state === 'starting') return
  const target =
    source.value === 'window'
      ? { window: windowId.value as number }
      : { display: (displays.value.find((d) => d.main) ?? displays.value[0]).id }
  starting.value = true
  micNote.value = false
  try {
    const r = await window.api.recorder.begin({ target, mic: mic.value, systemAudio: true })
    micNote.value = !!r.micSkipped
  } catch {
    // 失败由 RecorderService 的 error 状态呈现
  } finally {
    starting.value = false
    void refreshPermissions()
  }
}

async function stop(): Promise<void> {
  try {
    await window.api.recorder.stop()
  } catch {
    // 状态里的 error 会呈现
  }
}

function closeHud(): void {
  if (mode.value === 'error') errorDismissed.value = true
  // 倒计时中按 Esc：主进程取消倒计时，长条留在原位（不收起）；倒计时已结束、录制程序启动中则不响应
  if (starting.value && info.value.state === 'starting') return
  if (mode.value === 'card' || mode.value === 'error') void window.api.hud.hide()
}

/** 没录到内容时的「重试」：关掉出错卡，回到录制前的控制条 */
function retry(): void {
  errorDismissed.value = true
}

async function openSaved(): Promise<void> {
  try {
    await window.api.recorder.openSaved()
  } finally {
    errorDismissed.value = true
    void window.api.hud.hide()
  }
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape') {
    e.preventDefault()
    if (mode.value !== 'recording') closeHud()
    return
  }
  // Enter：焦点在长条空白处（不在任何按钮上）时开始录制；按钮自己的 Enter 走原生点击
  if (e.key === 'Enter' && mode.value === 'card') {
    const t = e.target as Element | null
    if (!t || !t.closest('button, [role="option"]')) {
      e.preventDefault()
      void start()
    }
  }
}

// ---- 状态与布局 ----

function tick(): void {
  if (info.value.state === 'stopping') return // 停止中：计时定格
  elapsed.value = info.value.startedAt ? (Date.now() - info.value.startedAt) / 1000 : 0
}

function applyState(next: RecorderStateInfo): void {
  if (next.state === 'error' && info.value.state !== 'error') errorDismissed.value = false
  info.value = next
  tick()
}

function reportLayout(): void {
  const el = stageEl.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const width = Math.ceil(r.width)
  // 长条本身的宽度（窗口面板可能比它宽）；没有长条（出错卡）时等于整体宽度
  // 用布局宽度（computed width，保留小数），不受进场动画的缩放影响；取整会让录制态右边缘偏出 1px 左右
  const barEl = el.querySelector('#hud-card') as HTMLElement | null
  const bar = barEl ? parseFloat(getComputedStyle(barEl).width) : 0
  void window.api.hud.setLayout({
    mode: mode.value,
    width,
    height: Math.ceil(r.height),
    mainWidth: bar > 0 ? bar : width
  })
}

// 指针在内容上才拦截鼠标；透明留白放行，不挡下面的窗口
let interactive: boolean | null = null
function onPointerMove(e: MouseEvent): void {
  const t = e.target as Element | null
  const on = !!t && t !== document.documentElement && t !== document.body && !!t.closest('[data-hud-content]')
  if (on === interactive) return
  interactive = on
  void window.api.hud.setInteractive(on)
}

watch(mode, async () => {
  await nextTick()
  reportLayout()
})

onMounted(async () => {
  offs.push(window.api.recorder.onState(applyState))
  offs.push(window.api.recorder.onTriggerStart(() => void start()))
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('focus', refreshAll)
  window.addEventListener('mousemove', onPointerMove)
  document.addEventListener('visibilitychange', onVisibility)
  if (stageEl.value) {
    observer = new ResizeObserver(() => reportLayout())
    observer.observe(stageEl.value)
  }
  timer = setInterval(tick, 250)
  applyState(await window.api.recorder.getState())
  refreshAll()
  await nextTick()
  reportLayout()
})

onUnmounted(() => {
  offs.forEach((f) => f())
  window.removeEventListener('keydown', onKeydown)
  window.removeEventListener('focus', refreshAll)
  window.removeEventListener('mousemove', onPointerMove)
  document.removeEventListener('visibilitychange', onVisibility)
  observer?.disconnect()
  if (timer) clearInterval(timer)
})
</script>

<template>
  <div
    id="hud"
    class="hud-root"
    :data-view="mode"
    :data-state="info.state"
    :style="testColor ? { background: testColor } : undefined"
  >
    <div ref="stageEl" :class="['stage', { 'stage-right': mode === 'recording' }]">
      <Transition name="float">
        <MicNotice v-if="showMicNotice" data-hud-content />
      </Transition>

      <Transition name="panel">
        <WindowDrawer
          v-if="panelVisible"
          data-hud-content
          :windows="windows"
          :degraded="degraded"
          :selected-id="windowId"
          @select="(id) => (windowId = id)"
          @confirm="confirmWindow"
        />
      </Transition>

      <HudToolbar
        v-if="mode === 'card' || mode === 'recording'"
        v-model:mic="mic"
        data-hud-content
        :phase="phase"
        :seconds="elapsed"
        :source="source"
        :mic-name="micName"
        :window-label="windowLabel"
        :mic-disabled="micUnauthorized"
        :can-start="canStart"
        :screen-missing="screenMissing"
        :degraded="degraded"
        @close="closeHud"
        @choose="chooseSource"
        @start="start"
        @stop="stop"
      />

      <ErrorCard
        v-else-if="mode === 'error'"
        data-hud-content
        :message="errorText"
        :can-open-saved="!!info.sessionDir"
        @close="closeHud"
        @retry="retry"
        @open-saved="openSaved"
      />
    </div>
    <span id="state" class="sr-only">{{ info.state }}</span>
  </div>
</template>

<style scoped>
.hud-root {
  position: fixed;
  inset: 0;
  overflow: hidden;
}
/* 内容贴窗口底部水平居中（面板、提示在长条上方），四周留出阴影空间（数值与 windows.ts 的 HUD_PAD 一致） */
.stage {
  position: fixed;
  bottom: 24px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  width: max-content;
}
.stage.stage-right {
  /* 录制中：长条右边缘贴窗口右侧留白，窗口向左加宽时「停止」不动（窗口由主进程摆放） */
  left: auto;
  right: 48px;
  transform: none;
  align-items: flex-end;
}
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.panel-enter-active,
.float-enter-active {
  transition:
    opacity 200ms ease-out,
    transform 200ms ease-out;
}
.panel-leave-active,
.float-leave-active {
  transition:
    opacity 150ms ease-out,
    transform 150ms ease-out;
}
.panel-enter-from,
.panel-leave-to {
  opacity: 0;
  transform: translateY(8px) scale(0.98);
}
.float-enter-from,
.float-leave-to {
  opacity: 0;
  transform: translateY(6px);
}
@media (prefers-reduced-motion: reduce) {
  .panel-enter-active,
  .panel-leave-active,
  .float-enter-active,
  .float-leave-active {
    transition: opacity 80ms linear;
  }
  .panel-enter-from,
  .panel-leave-to,
  .float-enter-from,
  .float-leave-to {
    transform: none;
  }
}
</style>
