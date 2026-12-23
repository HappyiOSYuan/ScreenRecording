import type { MicProblem } from './mic'
export const IPC = {
  getAppInfo: 'app:get-info',
  langGet: 'lang:get',
  langSet: 'lang:set',
  langState: 'lang:state',
  exportChooseOutput: 'export:chooseOutput',
  exportOpen: 'export:open',
  exportWrite: 'export:write',
  exportClose: 'export:close',
  exportAbort: 'export:abort',
  exportReveal: 'export:reveal',
  exportReport: 'export:report',
  logBadCursorImages: 'log:badCursorImages',
  updateGetState: 'update:get-state',
  updateCheck: 'update:check',
  updateDownload: 'update:download',
  updateCancel: 'update:cancel',
  updateInstall: 'update:install',
  updateSkip: 'update:skip',
  updateOpenRelease: 'update:open-release',
  updateSetPrefs: 'update:set-prefs',
  updateState: 'update:state',
  updateGetBusy: 'update:get-busy',
  updateBusy: 'update:busy',
  windowOpen: 'window:open',
  windowClose: 'window:close',
  windowReady: 'window:ready',
  windowHeight: 'window:height',
  windowOpenExternal: 'window:open-external',
  notifyGetState: 'notify:get-state',
  notifySetPrefs: 'notify:set-prefs',
  notifyOpenSettings: 'notify:open-settings',
  notifyState: 'notify:state',
  recorderSources: 'recorder:sources',
  recorderPermissions: 'recorder:permissions',
  recorderRequestPermission: 'recorder:request-permission',
  recorderOpenSettings: 'recorder:open-settings',
  recorderBegin: 'recorder:begin',
  recorderStop: 'recorder:stop',
  recorderGetState: 'recorder:get-state',
  recorderState: 'recorder:state',
  hudTriggerStart: 'hud:trigger-start',
  hudLayout: 'hud:layout',
  hudHide: 'hud:hide',
  hudInteractive: 'hud:interactive',
  hudDragStart: 'hud:drag-start',
  hudDragMove: 'hud:drag-move',
  hudDragEnd: 'hud:drag-end',
  hudPlacement: 'hud:placement',
  recorderOpenSaved: 'recorder:open-saved',
  permissionsStart: 'permissions:start',
  countdownTick: 'countdown:tick',
  projectLoad: 'project:load',
  projectSave: 'project:save',
  editorReport: 'editor:report',
  editorSaveRequest: 'editor:save-request',
  editorSaveResult: 'editor:save-result',
  editorSaveFailed: 'editor:save-failed'
} as const

/** 控制条窗口的形态：card=录制前长条（含倒计时期间），recording=录制中/停止中的长条（右边缘固定，向左加宽），error=录制出错卡 */
export type HudMode = 'card' | 'recording' | 'error'

/** 渲染进程报告的内容尺寸（不含阴影留白）；mainWidth 是长条本身的宽度（窗口列表抽屉可能比长条更宽，长条在内容里水平居中） */
export interface HudLayout {
  mode: HudMode
  width: number
  height: number
  mainWidth: number
  /** 渲染进程当前使用的布局朝向（主进程只采纳与自己一致的那份上报，避免朝向切换瞬间用错尺寸） */
  orientation: HudOrientation
  /** 竖排：长条本身的高度（横排为 0） */
  barHeight: number
  /** 竖排：长条顶边相对内容顶边的偏移（抽屉比长条高时长条在内容里垂直居中） */
  barOffset: number
}

/** 控制条朝向：横排 / 贴左竖排 / 贴右竖排（由主进程按拖动时的指针位置决定） */
export type HudOrientation = 'horizontal' | 'vertical-left' | 'vertical-right'

/** 主进程告诉渲染进程的摆放结果：朝向，以及竖排时长条要反向补偿的纵向位移（窗口被夹进工作区后，长条仍留在原屏幕位置） */
export interface HudPlacement {
  orientation: HudOrientation
  barShift: number
}

export interface AppInfo {
  name: string
  version: string
  electron: string
}

export interface DisplayInfo {
  id: number
  main: boolean
  width: number
  height: number
  pixelWidth: number
  pixelHeight: number
  scale: number
}

export interface WindowInfo {
  id: number
  pid: number
  bundleId: string
  appName: string
  title: string
  frame: { x: number; y: number; w: number; h: number }
  onScreen: boolean
  thumbnail?: string
}

export interface SourceList {
  displays: DisplayInfo[]
  windows: WindowInfo[]
  /** 读取列表失败后的降级结果：只有显示器，没有窗口 */
  degraded?: boolean
}

export type PermissionKind = 'screen' | 'accessibility' | 'microphone'

export interface PermissionStatus {
  screen: boolean
  accessibility: boolean
  microphone: 'granted' | 'denied' | 'notDetermined' | 'restricted'
  /** 默认麦克风名称（录制程序提供，没有输入设备时缺省） */
  micName?: string
}

export type RecorderStateName = 'idle' | 'starting' | 'recording' | 'stopping' | 'error'

export interface RecorderStateInfo {
  state: RecorderStateName
  sessionDir: string | null
  /** 开始录制的时刻（Date.now() 毫秒），非录制中为 null */
  startedAt: number | null
  error: string | null
}

export interface RecordTarget {
  display?: number
  window?: number
}

export interface BeginOptions {
  target: RecordTarget
  mic: boolean
  systemAudio: boolean
}

export interface BeginResult {
  started: boolean
  /** started 为 false 时的原因 */
  reason?: 'permission' | 'busy'
  /** 勾了麦克风但本次录制不含麦克风：没授权，或没有输入设备 */
  micSkipped?: MicProblem
}

/** 录制程序的原始事件（见 native/recorder/PROTOCOL.md） */
export interface RecorderEvent {
  event: string
  message?: string
  [key: string]: unknown
}

export interface LoadedProject {
  meta: unknown
  cursorText: string
  /** project.json 的解析结果；文件不存在时为 null */
  project: unknown
  videoPath: string
}

/** 编辑器渲染进程上报给主进程的状态（关闭窗口时据此询问） */
export interface EditorReportPayload {
  ready: boolean
  dirty: boolean
  persisted: boolean
  exporting: boolean
}

/** 控制条拖动结束的结果：长条靠近屏幕哪条边（竖排布局预留，本轮只给出结果） */
export interface HudDragEnd {
  /** 松手时的朝向 */
  orientation?: HudOrientation
  edge: 'left' | 'right' | 'none'
  /** 长条到该边的距离（像素，DIP） */
  distance: number
}
