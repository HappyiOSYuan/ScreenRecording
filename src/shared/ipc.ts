export const IPC = {
  getAppInfo: 'app:get-info',
  exportChooseOutput: 'export:chooseOutput',
  exportOpen: 'export:open',
  exportWrite: 'export:write',
  exportClose: 'export:close',
  exportAbort: 'export:abort',
  exportReveal: 'export:reveal',
  recorderSources: 'recorder:sources',
  recorderPermissions: 'recorder:permissions',
  recorderRequestPermission: 'recorder:request-permission',
  recorderOpenSettings: 'recorder:open-settings',
  recorderBegin: 'recorder:begin',
  recorderStop: 'recorder:stop',
  recorderGetState: 'recorder:get-state',
  recorderState: 'recorder:state',
  recorderEvent: 'recorder:event',
  hudTriggerStart: 'hud:trigger-start',
  hudLayout: 'hud:layout',
  hudHide: 'hud:hide',
  hudInteractive: 'hud:interactive',
  recorderOpenSaved: 'recorder:open-saved',
  permissionsStart: 'permissions:start',
  countdownTick: 'countdown:tick',
  projectLoad: 'project:load',
  projectSave: 'project:save'
} as const

/** 控制条窗口的形态：card=录制前长条（含倒计时期间），recording=录制中/停止中的长条（右边缘固定，向左加宽），error=录制出错卡 */
export type HudMode = 'card' | 'recording' | 'error'

/** 渲染进程报告的内容尺寸（不含阴影留白）；mainWidth 是长条本身的宽度（窗口列表抽屉可能比长条更宽，长条在内容里水平居中） */
export interface HudLayout {
  mode: HudMode
  width: number
  height: number
  mainWidth: number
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
  /** 勾了麦克风但没授权：本次录制不含麦克风 */
  micSkipped?: boolean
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
