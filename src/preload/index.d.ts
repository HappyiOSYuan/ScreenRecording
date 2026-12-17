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
  export: ExportApi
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
