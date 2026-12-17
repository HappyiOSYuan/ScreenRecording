import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IPC,
  type AppInfo,
  type BeginOptions,
  type BeginResult,
  type HudLayout,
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
    setLayout: (layout: HudLayout): Promise<void> => ipcRenderer.invoke(IPC.hudLayout, layout),
    hide: (): Promise<void> => ipcRenderer.invoke(IPC.hudHide),
    /** 指针在内容上 true，在透明留白上 false（留白不挡下面的窗口） */
    setInteractive: (on: boolean): Promise<void> => ipcRenderer.invoke(IPC.hudInteractive, on)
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
  }
}

contextBridge.exposeInMainWorld('api', api)
