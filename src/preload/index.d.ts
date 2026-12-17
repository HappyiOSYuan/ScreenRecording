import type {
  AppInfo,
  BeginOptions,
  BeginResult,
  HudLayout,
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
  setLayout(layout: HudLayout): Promise<void>
  hide(): Promise<void>
  /** 指针在内容上 true，在透明留白上 false（留白不挡下面的窗口） */
  setInteractive(on: boolean): Promise<void>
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
}

declare global {
  interface Window {
    api: Api
  }
}
