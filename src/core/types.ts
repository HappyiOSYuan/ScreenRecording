/** 核心数据类型。时间一律是「相对首帧的秒数」，坐标一律是源视频像素。 */

export interface CursorSample {
  t: number
  x: number
  y: number
  /** 鼠标按键位掩码（0 = 无按键） */
  buttons: number
}

export interface ClickEvent {
  t: number
  type: 'down' | 'up'
  button: number
  x: number
  y: number
  buttons: number
}

/** 被录制窗口的位置（窗口录制时由录制程序写入） */
export interface WindowFrameSample {
  t: number
  x: number
  y: number
  w: number
  h: number
}

/** 按键事件：只表示「此刻有按键」，不含按了哪个键。caret 是文字插入点（源视频像素），拿不到则没有。 */
export interface KeyEvent {
  t: number
  caret?: { x: number; y: number; w: number; h: number }
}

/** 光标样式名。除 custom 外都有矢量图（由本应用自己画）。 */
export type CursorKind =
  | 'arrow'
  | 'ibeam'
  | 'pointer'
  | 'openHand'
  | 'closedHand'
  | 'crosshair'
  | 'notAllowed'
  | 'resizeEW'
  | 'resizeNS'
  | 'resizeNWSE'
  | 'resizeNESW'
  | 'custom'

/** 光标图像定义。id 是本次录制内的编号；宽高和热点单位是点。 */
export interface CursorImage {
  t: number
  id: number
  kind: CursorKind
  w: number
  h: number
  hx: number
  hy: number
  /** base64 PNG，只有 custom 才有 */
  png?: string
}

/** 样式变化。id 为 null 表示箭头（隐藏时、或引用的图像不可用时） */
export interface ShapeEvent {
  t: number
  id: number | null
  hidden: boolean
}

export interface ScrollEvent {
  t: number
  x: number
  y: number
  dx: number
  dy: number
}

export interface Telemetry {
  samples: CursorSample[]
  clicks: ClickEvent[]
  windowFrames: WindowFrameSample[]
  /** 按键事件（旧录制没有，为空数组） */
  keys: KeyEvent[]
  /** 光标图像、样式变化、滚轮（旧录制没有，为空数组） */
  cursorImages: CursorImage[]
  shapes: ShapeEvent[]
  scrolls: ScrollEvent[]
}

/** meta.json（字段来自 sck-recorder 的输出） */
export interface RecordingMeta {
  audioDroppedBeforeFirstFrame?: number
  clockOffsetHostMinusUptime?: number
  codec: string
  cursorSamples: number
  displayID?: number
  windowID?: number
  droppedBackpressure?: number
  firstAudioPTS?: Record<string, number>
  firstFramePTS: number
  fps: number
  frames: number
  frameStatusCounts?: Record<string, number>
  micAudioSamples?: number
  /** 按键次数 / 带插入点的次数（旧录制没有） */
  keyEvents?: number
  caretSamples?: number
  scale: number
  showsCursor?: boolean
  sizePixels: { w: number; h: number }
  sizePoints: { w: number; h: number }
  systemAudioSamples?: number
  wallClockStart?: string
  wallClockStop?: string
  /** 录制时长（秒）。当前 meta.json 没有此字段；有则优先使用 */
  durationSec?: number
}

export type ZoomFocus = 'follow' | { x: number; y: number }
export type ZoomOrigin = 'auto' | 'manual'

export interface ZoomRegion {
  id: string
  start: number
  end: number
  scale: number
  /** 'follow' 跟随光标 | {x,y} 固定点（0–1，相对画面） */
  focus: ZoomFocus
  origin: ZoomOrigin
}

export interface BackgroundSettings {
  type: 'color' | 'gradient' | 'wallpaper'
  value: string
}

export interface FrameSettings {
  padding: number
  radius: number
  shadow: number
}

export interface CursorSettings {
  size: number
  smoothing: number
  click: 'ripple' | 'none'
  /** 静止时隐藏光标 */
  hideWhenIdle: boolean
}

export interface ExportSettings {
  preset: '1080p' | 'source'
}

export interface Project {
  version: number
  source: { video: string; cursor: string; meta: string }
  trim: { start: number; end: number }
  zooms: ZoomRegion[]
  background: BackgroundSettings
  frame: FrameSettings
  cursor: CursorSettings
  export: ExportSettings
}
