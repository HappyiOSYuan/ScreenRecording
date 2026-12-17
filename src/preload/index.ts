import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IPC,
  type AppInfo,
  type BeginOptions,
  type BeginResult,
  type EditorReportPayload,
  type HudDragEnd,
  type HudLayout,
  type HudPlacement,
  type LoadedProject,
  type PermissionKind,
  type PermissionStatus,
  type RecorderEvent,
  type RecorderStateInfo,
  type SourceList
} from '@shared/ipc'

/** 订阅主进程推送，返回取消订阅函数。 */
function subscribe<T>(channel: string, cb: (payload: T) => void): () => void {
  const handler = (_e: IpcRendererEvent, payload: T): void => cb(payload)
  ipcRenderer.on(channel, handler)
  return () => {
    ipcRenderer.removeListener(channel, handler)
  }
}

const api = {
  /** 当前系统：darwin | win32 | linux（渲染进程不直接访问 process） */
  platform: process.platform,
  getAppInfo: (): Promise<AppInfo> => ipcRenderer.invoke(IPC.getAppInfo),
  export: {
    chooseOutput: (defaultName: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.exportChooseOutput, defaultName),
    open: (path: string): Promise<number> => ipcRenderer.invoke(IPC.exportOpen, path),
    write: (id: number, position: number, bytes: Uint8Array): Promise<void> =>
      ipcRenderer.invoke(IPC.exportWrite, id, position, bytes),
    close: (id: number): Promise<void> => ipcRenderer.invoke(IPC.exportClose, id),
    abort: (id: number): Promise<void> => ipcRenderer.invoke(IPC.exportAbort, id),
    reveal: (path: string): Promise<void> => ipcRenderer.invoke(IPC.exportReveal, path)
  },
  recorder: {
    listSources: (): Promise<SourceList> => ipcRenderer.invoke(IPC.recorderSources),
    permissions: (): Promise<PermissionStatus> => ipcRenderer.invoke(IPC.recorderPermissions),
    requestPermission: (kind: PermissionKind): Promise<PermissionStatus> =>
      ipcRenderer.invoke(IPC.recorderRequestPermission, kind),
    openSettings: (kind: PermissionKind): Promise<void> => ipcRenderer.invoke(IPC.recorderOpenSettings, kind),
    begin: (options: BeginOptions): Promise<BeginResult> => ipcRenderer.invoke(IPC.recorderBegin, options),
    stop: (): Promise<void> => ipcRenderer.invoke(IPC.recorderStop),
    /** 录制出错后打开已保存的内容 */
    openSaved: (): Promise<void> => ipcRenderer.invoke(IPC.recorderOpenSaved),
    getState: (): Promise<RecorderStateInfo> => ipcRenderer.invoke(IPC.recorderGetState),
    onState: (cb: (info: RecorderStateInfo) => void): (() => void) => subscribe(IPC.recorderState, cb),
    onEvent: (cb: (ev: RecorderEvent) => void): (() => void) => subscribe(IPC.recorderEvent, cb),
    onTriggerStart: (cb: () => void): (() => void) => subscribe<undefined>(IPC.hudTriggerStart, () => cb())
  },
  hud: {
    setLayout: (layout: HudLayout): Promise<HudPlacement> => ipcRenderer.invoke(IPC.hudLayout, layout),
    /** 主进程推送朝向 / 长条补偿位移（拖动贴边、隐藏后再显示回到横排） */
    onPlacement: (cb: (p: HudPlacement) => void): (() => void) => subscribe(IPC.hudPlacement, cb),
    hide: (): Promise<void> => ipcRenderer.invoke(IPC.hudHide),
    /** 指针在内容上 true，在透明留白上 false（留白不挡下面的窗口） */
    setInteractive: (on: boolean): Promise<void> => ipcRenderer.invoke(IPC.hudInteractive, on),
    /** 拖动：start 记下窗口起点；move 给出相对按下点的位移，以及指针的屏幕坐标（DIP，用来判定贴边竖排；不给则保持当前朝向）；end 落定为新锚点并返回靠边信息 */
    dragStart: (): void => ipcRenderer.send(IPC.hudDragStart),
    dragMove: (dx: number, dy: number, px?: number, py?: number): void => ipcRenderer.send(IPC.hudDragMove, dx, dy, px, py),
    dragEnd: (): Promise<HudDragEnd> => ipcRenderer.invoke(IPC.hudDragEnd)
  },
  permissions: {
    /** 权限窗口里的「开始录制」：关闭权限窗口，让控制条按当前选择开始 */
    start: (): Promise<void> => ipcRenderer.invoke(IPC.permissionsStart)
  },
  countdown: {
    onTick: (cb: (n: number) => void): (() => void) => subscribe(IPC.countdownTick, cb)
  },
  project: {
    load: (dir: string): Promise<LoadedProject> => ipcRenderer.invoke(IPC.projectLoad, dir),
    save: (dir: string, project: unknown): Promise<void> => ipcRenderer.invoke(IPC.projectSave, dir, project)
  },
  editor: {
    report: (r: EditorReportPayload): void => ipcRenderer.send(IPC.editorReport, r),
    onSaveRequest: (cb: (id: number) => void): (() => void) => subscribe(IPC.editorSaveRequest, cb),
    saveResult: (id: number, ok: boolean, message?: string): Promise<void> =>
      ipcRenderer.invoke(IPC.editorSaveResult, id, ok, message),
    saveFailed: (message: string): Promise<void> => ipcRenderer.invoke(IPC.editorSaveFailed, message)
  }
}

contextBridge.exposeInMainWorld('api', api)
