import type { LangSetting, LangState } from '../shared/i18n/core'
import type {
  AppInfo,
  BeginOptions,
  BeginResult,
  EditorReportPayload,
  HudDragEnd,
  HudLayout,
  HudPlacement,
  LoadedProject,
  PermissionKind,
  PermissionStatus,
  RecorderEvent,
  RecorderStateInfo,
  SourceList
} from '../shared/ipc'
import type { AppWindowView, UpdateBusy } from '../shared/appWindows'
import type { NotifyPrefs, NotifySnapshot } from '../shared/notify'
import type { UpdateInstallResult, UpdatePrefs, UpdateSnapshot } from '../shared/update'

export interface LangApi {
  /** 页面加载时的语言状态（同步可得） */
  initial: LangState
  set(setting: LangSetting): Promise<LangState>
  onState(cb: (s: LangState) => void): () => void
}

export interface ExportApi {
  /** 系统保存对话框；取消返回 null */
  chooseOutput(defaultName: string): Promise<string | null>
  /** 打开输出文件，返回写入 id */
  open(path: string): Promise<number>
  write(id: number, position: number, bytes: Uint8Array): Promise<void>
  close(id: number): Promise<void>
  /** 关闭并删除半成品 */
  abort(id: number): Promise<void>
  reveal(path: string): Promise<void>
  /** 上报导出结果（主进程据此决定是否弹通知）；只认 open 过的路径，用户取消不上报 */
  report(path: string, ok: boolean): Promise<void>
}

export interface LogApi {
  /** 自定义光标图像解码失败（按箭头画），记到主进程日志 */
  badCursorImages(ids: number[]): void
}

export interface UpdateApi {
  getState(): Promise<UpdateSnapshot>
  /** 手动检查；结果在 state 里 */
  check(): Promise<void>
  download(): Promise<void>
  cancel(): Promise<void>
  /** 退出并安装；录制 / 导出中返回 busy。编辑器有未保存内容时会先询问，用户取消则放弃安装 */
  install(): Promise<UpdateInstallResult>
  skip(version: string): Promise<void>
  /** 浏览器打开下载页（各种失败的退路） */
  openRelease(): Promise<void>
  setPrefs(patch: Partial<UpdatePrefs>): Promise<UpdatePrefs>
  onState(cb: (s: UpdateSnapshot) => void): () => void
  /** 现在不能重启安装的原因 */
  getBusy(): Promise<UpdateBusy>
  /** 只在更新小窗里推送 */
  onBusy(cb: (b: UpdateBusy) => void): () => void
}

export interface AppWindowsApi {
  open(view: AppWindowView): Promise<void>
  close(): Promise<void>
  /** 页面内容准备好了，可以显示 */
  ready(): Promise<void>
  /** 更新小窗按内容调整高度 */
  setHeight(height: number): Promise<void>
  /** 只打开 https 地址 */
  openExternal(url: string): Promise<void>
}

export interface NotifyApi {
  getState(): Promise<NotifySnapshot>
  setPrefs(patch: Partial<NotifyPrefs>): Promise<NotifyPrefs>
  /** 打开系统的通知设置 */
  openSettings(): Promise<void>
  onState(cb: (s: NotifySnapshot) => void): () => void
}

export interface RecorderApi {
  listSources(): Promise<SourceList>
  permissions(): Promise<PermissionStatus>
  requestPermission(kind: PermissionKind): Promise<PermissionStatus>
  /** 打开系统设置里对应的隐私页 */
  openSettings(kind: PermissionKind): Promise<void>
  /** 权限检查 → 倒计时 → 开始录制；屏幕录制权限未开时打开权限窗口并返回 started=false */
  begin(options: BeginOptions): Promise<BeginResult>
  stop(): Promise<void>
  /** 录制出错后打开已保存的内容 */
  openSaved(): Promise<void>
  getState(): Promise<RecorderStateInfo>
  onState(cb: (info: RecorderStateInfo) => void): () => void
  onEvent(cb: (ev: RecorderEvent) => void): () => void
  /** 菜单栏「开始录制」：让 HUD 按当前选择开始 */
  onTriggerStart(cb: () => void): () => void
}

export interface ProjectApi {
  load(dir: string): Promise<LoadedProject>
  save(dir: string, project: unknown): Promise<void>
}

export interface HudApi {
  setLayout(layout: HudLayout): Promise<HudPlacement>
  /** 主进程推送朝向 / 长条补偿位移 */
  onPlacement(cb: (p: HudPlacement) => void): () => void
  hide(): Promise<void>
  /** 指针在内容上 true，在透明留白上 false（留白不挡下面的窗口） */
  setInteractive(on: boolean): Promise<void>
  /** 拖动控制条：start 记下窗口起点；move 给出相对按下点的位移（DIP）；end 落定为新锚点并返回靠边信息 */
  dragStart(): void
  /** px/py：指针的屏幕坐标（DIP）；不给则保持当前朝向 */
  dragMove(dx: number, dy: number, px?: number, py?: number): void
  dragEnd(): Promise<HudDragEnd>
}

export interface EditorApi {
  /** 上报状态（是否有未保存改动等），主进程据此在关闭窗口时询问 */
  report(r: EditorReportPayload): void
  /** 主进程请求保存（关闭窗口时选了「保存」）；处理完用 saveResult 回复 */
  onSaveRequest(cb: (id: number) => void): () => void
  saveResult(id: number, ok: boolean, message?: string): Promise<void>
  /** ⌘S 保存失败：让主进程弹出错误提示 */
  saveFailed(message: string): Promise<void>
}

export interface Api {
  /** 当前系统：darwin | win32 | linux */
  platform: string
  getAppInfo(): Promise<AppInfo>
  lang: LangApi
  log: LogApi
  export: ExportApi
  update: UpdateApi
  notify: NotifyApi
  appWindows: AppWindowsApi
  recorder: RecorderApi
  hud: HudApi
  permissions: { start(): Promise<void> }
  countdown: { onTick(cb: (n: number) => void): () => void }
  project: ProjectApi
  editor: EditorApi
}

declare global {
  interface Window {
    api: Api
  }
}
