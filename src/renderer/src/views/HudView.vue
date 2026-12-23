<script setup lang="ts">
// 控制条（横排长条：录制前 / 录制中原地变「停止」；录制出错卡；拖到屏幕左右两侧变竖排）。同一个窗口，按状态换形态，
// 内容尺寸通过 api.hud.setLayout 报告给主进程，由主进程摆放窗口。
import { getLang, nativeText, t } from '../i18n'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import type { DisplayInfo, HudMode, HudOrientation, HudPlacement, PermissionStatus, RecorderStateInfo, WindowInfo } from '@shared/ipc'
import { micProblem, type MicProblem } from '@shared/mic'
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
/** 设备名；空 = 没拿到，显示「麦克风」 */
const deviceName = ref('')
const micName = computed(() => (deviceName.value ? nativeText(deviceName.value) : t('麦克风')))
const perms = ref<PermissionStatus | null>(null)
const info = ref<RecorderStateInfo>({ state: 'idle', sessionDir: null, startedAt: null, error: null })
const starting = ref(false)
/** 上次开始录制时麦克风被跳过的原因 */
const micNote = ref<MicProblem>()
const errorDismissed = ref(false)
const elapsed = ref(0)
const stageEl = ref<HTMLElement | null>(null)
// 朝向由主进程按拖动时的指针位置决定（推送 / 随布局上报的回复），渲染进程只负责按它换布局
const orientation = ref<HudOrientation>('horizontal')
const barShift = ref(0)
const vertical = computed(() => orientation.value !== 'horizontal')
/** 竖排时抽屉 / 提示 / 出错卡朝屏幕内侧展开：贴右向左（进场从 +x 来），贴左向右 */
const enterX = computed(() => (orientation.value === 'vertical-left' ? '-8px' : '8px'))
const origin = computed(() => (orientation.value === 'vertical-left' ? 'left center' : 'right center'))
/** 竖排抽屉的滚动视口上限：屏幕矮时收缩（上下各留 16 与阴影，再减去面板内边距） */
const drawerMaxHeight = computed(() => Math.max(152, Math.min(416, window.screen.availHeight - 106)))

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
const currentMicProblem = computed(() => micProblem(perms.value, window.api.platform))
const micUnauthorized = computed(() => currentMicProblem.value === 'unauthorized')
/** 提示胶囊的原因；未授权优先，「没有设备」只在麦克风开着时提示 */
const micNoticeReason = computed<MicProblem | null>(() => {
  if (micUnauthorized.value || micNote.value === 'unauthorized') return 'unauthorized'
  if (!mic.value) return null
  return currentMicProblem.value ?? micNote.value ?? null
})
// 竖排：点「开始录制」进入倒计时的瞬间，提示胶囊先收起
const showMicNotice = computed(
  () => mode.value === 'card' && micNoticeReason.value !== null && !(vertical.value && starting.value)
)
const screenMissing = computed(() => window.api.platform !== 'win32' && perms.value !== null && !perms.value.screen)
const canStart = computed(() => (source.value === 'display' ? displays.value.length > 0 : windowId.value !== null))

/** 把录制程序的原始错误译成人话；原始信息已由主进程写日志 */
function errorReason(raw: string): string {
  if (/-3805/.test(raw)) return t('系统中断了录制')
  // i18n-ignore: 匹配录制程序的原始错误
  if (/window closed|窗口.*关闭/i.test(raw)) return t('被录制的窗口已关闭')
  return t('录制程序出错')
}

// 会话目录还在 = 录到了内容（录到不足 1 秒的主进程已删掉目录）
const errorText = computed(() => {
  const reason = errorReason(info.value.error ?? '')
  return info.value.sessionDir ? t('录制中断：{reason}，已保存之前的内容', { reason }) : t('录制没能开始：{reason}', { reason })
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

/** 只采用最后一次发起的读取结果：插拔时几次读取可能乱序返回 */
let permissionsRead = 0
async function refreshPermissions(): Promise<void> {
  const read = ++permissionsRead
  try {
    const next = await window.api.recorder.permissions()
    if (read !== permissionsRead) return
    perms.value = next
    // 有没有设备以最新读到的为准
    if (micNote.value === 'no-device') micNote.value = undefined
  } catch {
    // 查不到时按「未知」处理：不禁用按钮
  }
}

async function refreshMicName(): Promise<void> {
  const read = permissionsRead
  let name = perms.value?.micName?.trim() ?? ''
  if (!name && currentMicProblem.value !== 'no-device') {
    try {
      const inputs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput')
      const def = inputs.find((d) => d.deviceId === 'default') ?? inputs[0]
      // i18n-ignore: 去掉系统给默认设备名加的前缀
      name = (def?.label ?? '').replace(/^(默认|Default)\s*[-–—]\s*/, '').trim()
    } catch {
      name = ''
    }
  }
  if (read === permissionsRead) deviceName.value = name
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

// ---- 设备插拔 ----
// 等事件停下来再读（插拔会连发几次，最后一次变化不能丢，所以不走 refreshAll 的节流）。
// 倒计时、录制中、出错卡不读，记下来回到录制前的卡片再读。
const DEVICE_SETTLE_MS = 400
let deviceTimer: ReturnType<typeof setTimeout> | undefined
let devicesDirty = false
const idleCard = computed(() => mode.value === 'card' && !starting.value && info.value.state !== 'starting')

function readDevices(): void {
  clearTimeout(deviceTimer)
  deviceTimer = setTimeout(() => {
    if (!devicesDirty || !idleCard.value) return
    devicesDirty = false
    void refreshPermissions().then(refreshMicName)
  }, DEVICE_SETTLE_MS)
}

function onDeviceChange(): void {
  devicesDirty = true
  readDevices()
}

watch(idleCard, (idle) => {
  if (idle && devicesDirty) readDevices()
})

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
  micNote.value = undefined
  if (vertical.value) panelOpen.value = false // 竖排：倒计时开始前先收起抽屉
  try {
    const r = await window.api.recorder.begin({ target, mic: mic.value, systemAudio: true })
    micNote.value = r.micSkipped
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
  // 竖排：长条高度，以及长条顶边相对内容顶边的偏移（抽屉比长条高时长条在内容里垂直居中；用布局高度，不受进场缩放影响）
  const barHeight = vertical.value && barEl ? parseFloat(getComputedStyle(barEl).height) : 0
  const barOffset = barHeight > 0 ? Math.max(0, (parseFloat(getComputedStyle(el).height) - barHeight) / 2) : 0
  void window.api.hud
    .setLayout({
      mode: mode.value,
      width,
      height: Math.ceil(r.height),
      mainWidth: bar > 0 ? bar : width,
      orientation: orientation.value,
      barHeight,
      barOffset
    })
    .then(applyPlacement)
}

function applyPlacement(p: HudPlacement): void {
  if (!p) return
  orientation.value = p.orientation // 朝向变了由 watch 重新上报真实尺寸
  barShift.value = p.barShift
}

// 指针在内容上才拦截鼠标；透明留白放行，不挡下面的窗口
let interactive: boolean | null = null
function onPointerMove(e: MouseEvent): void {
  if (drag) return // 拖动中不切换穿透状态
  const t = e.target as Element | null
  const on = !!t && t !== document.documentElement && t !== document.body && !!t.closest('[data-hud-content]')
  if (on === interactive) return
  interactive = on
  void window.api.hud.setInteractive(on)
}

// ---- 拖动 ----
// 按住长条 / 出错卡的空白处拖动整个窗口。不用 -webkit-app-region：控制条是不激活面板（还要对透明留白做鼠标穿透），
// 改用 pointer 事件 + IPC 让主进程移动窗口；这样不会抢键盘焦点，也能被自动化测试驱动。
const NO_DRAG = 'button, [role="switch"], [role="radio"], input, select, textarea, a, #timer, #error-message'
const DRAG_THRESHOLD = 3
let drag: { x: number; y: number; moved: boolean } | null = null

function onDragMove(e: PointerEvent): void {
  if (!drag) return
  const dx = e.screenX - drag.x
  const dy = e.screenY - drag.y
  if (!drag.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return
  if (!drag.moved) {
    // 开始拖动时抽屉开着：先收起，避免拖着大面板移动
    panelOpen.value = false
  }
  drag.moved = true
  window.api.hud.dragMove(dx, dy, e.screenX, e.screenY)
}

function endDrag(): void {
  window.removeEventListener('pointermove', onDragMove)
  window.removeEventListener('pointerup', endDrag)
  window.removeEventListener('pointercancel', endDrag)
  const moved = drag?.moved
  drag = null
  if (moved) void window.api.hud.dragEnd()
}

function onDragDown(e: PointerEvent): void {
  if (e.button !== 0 || drag) return
  const t = e.target as Element | null
  if (!t || !t.closest('#hud-card, [role="alert"]') || t.closest(NO_DRAG)) return
  drag = { x: e.screenX, y: e.screenY, moved: false }
  window.api.hud.dragStart()
  window.addEventListener('pointermove', onDragMove)
  window.addEventListener('pointerup', endDrag)
  window.addEventListener('pointercancel', endDrag)
}

// 换语言后长条宽度会变（窗口面板更宽时整体尺寸不变，ResizeObserver 不会触发）
watch([mode, orientation, () => getLang()], async () => {
  await nextTick()
  reportLayout()
})

onMounted(async () => {
  offs.push(window.api.recorder.onState(applyState))
  offs.push(window.api.hud.onPlacement(applyPlacement))
  offs.push(window.api.recorder.onTriggerStart(() => void start()))
  window.addEventListener('keydown', onKeydown)
  window.addEventListener('focus', refreshAll)
  window.addEventListener('mousemove', onPointerMove)
  window.addEventListener('pointerdown', onDragDown)
  document.addEventListener('visibilitychange', onVisibility)
  navigator.mediaDevices.addEventListener('devicechange', onDeviceChange)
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
  window.removeEventListener('pointerdown', onDragDown)
  endDrag()
  document.removeEventListener('visibilitychange', onVisibility)
  navigator.mediaDevices.removeEventListener('devicechange', onDeviceChange)
  clearTimeout(deviceTimer)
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
    <div
      ref="stageEl"
      :class="[
        'stage',
        vertical ? ['v', orientation === 'vertical-left' ? 'v-left' : 'v-right'] : { 'stage-right': mode === 'recording' }
      ]"
      :style="vertical ? { '--enter-x': enterX, '--origin': origin } : undefined"
    >
      <!-- 横排：提示、抽屉在长条上方 -->
      <Transition name="float">
        <MicNotice v-if="!vertical && showMicNotice" :reason="micNoticeReason!" data-hud-content />
      </Transition>

      <Transition name="panel">
        <WindowDrawer
          v-if="!vertical && panelVisible"
          data-hud-content
          :windows="windows"
          :degraded="degraded"
          :selected-id="windowId"
          @select="(id) => (windowId = id)"
          @confirm="confirmWindow"
        />
      </Transition>

      <!-- 竖排：抽屉在长条内侧，与长条垂直居中对齐；麦克风提示在抽屉上方（没有抽屉时在麦克风组内侧，见 HudToolbar） -->
      <Transition name="panel-v">
        <div v-if="vertical && panelVisible" :class="['side-col', { padded: showMicNotice }]">
          <Transition name="float-v">
            <MicNotice v-if="showMicNotice" :reason="micNoticeReason!" class="notice-above" data-hud-content />
          </Transition>
          <WindowDrawer
            data-hud-content
            vertical
            :max-height="drawerMaxHeight"
            :windows="windows"
            :degraded="degraded"
            :selected-id="windowId"
            @select="(id) => (windowId = id)"
            @confirm="confirmWindow"
          />
        </div>
      </Transition>

      <HudToolbar
        v-if="mode === 'card' || mode === 'recording'"
        :key="orientation"
        v-model:mic="mic"
        data-hud-content
        :orientation="orientation"
        :bar-shift="barShift"
        :mic-notice-shown="showMicNotice"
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
      >
        <template #mic-notice>
          <Transition name="float-v">
            <MicNotice v-if="showMicNotice && !panelVisible" :reason="micNoticeReason!" data-hud-content />
          </Transition>
        </template>
      </HudToolbar>

      <ErrorCard
        v-else-if="mode === 'error'"
        data-hud-content
        :vertical="vertical"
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
  cursor: default; /* 可拖动区域用默认箭头，不用手形（mac 习惯） */
  user-select: none; /* 拖动时不选中文字 */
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
.stage.v {
  /* 竖排：长条贴窗口外侧（窗口紧贴屏幕边，外侧留白 16 = 长条离屏幕边的距离），抽屉 / 提示 / 出错卡在内侧 */
  top: 16px;
  bottom: auto;
  transform: none;
  flex-direction: row;
  align-items: center;
  justify-content: flex-end;
  gap: 10px;
  min-width: 350px; /* 80 + 10 + 260：给悬停提示、麦克风提示留出窗口空间（透明区域鼠标穿透） */
}
.stage.v-right {
  left: auto;
  right: 16px;
}
.stage.v-left {
  left: 16px;
  right: auto;
  flex-direction: row-reverse;
}
.side-col {
  position: relative;
}
.side-col.padded {
  padding: 38px 0; /* 抽屉上方 8px 留给麦克风提示（约 30 高），上下对称以免抽屉偏离长条中线 */
}
.side-col :deep(.notice-above),
.side-col .notice-above {
  position: absolute;
  top: 0;
}
.stage.v-right .side-col .notice-above {
  right: 0;
}
.stage.v-left .side-col .notice-above {
  left: 0;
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
.panel-v-enter-active,
.float-v-enter-active {
  transition:
    opacity 200ms ease-out,
    transform 200ms ease-out;
  transform-origin: var(--origin);
}
.float-v-enter-active {
  transition-duration: 180ms;
}
.panel-v-leave-active,
.float-v-leave-active {
  transition:
    opacity 150ms ease-out,
    transform 150ms ease-out;
  transform-origin: var(--origin);
}
.float-v-leave-active {
  transition-duration: 140ms;
}
.panel-v-enter-from,
.panel-v-leave-to {
  opacity: 0;
  transform: translateX(var(--enter-x)) scale(0.98);
}
.float-v-enter-from,
.float-v-leave-to {
  opacity: 0;
  transform: translateX(calc(var(--enter-x) * 0.75));
}
@media (prefers-reduced-motion: reduce) {
  .panel-v-enter-active,
  .panel-v-leave-active,
  .float-v-enter-active,
  .float-v-leave-active,
  .panel-enter-active,
  .panel-leave-active,
  .float-enter-active,
  .float-leave-active {
    transition: opacity 80ms linear;
  }
  .panel-enter-from,
  .panel-leave-to,
  .float-enter-from,
  .float-leave-to,
  .panel-v-enter-from,
  .panel-v-leave-to,
  .float-v-enter-from,
  .float-v-leave-to {
    transform: none;
  }
}
</style>
