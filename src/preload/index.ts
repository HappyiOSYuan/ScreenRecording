import type { LangSetting, LangState } from '@shared/i18n/core'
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
import type { AppWindowView, UpdateBusy } from '@shared/appWindows'
import type { NotifyPrefs, NotifySnapshot } from '@shared/notify'
import type { UpdateInstallResult, UpdatePrefs, UpdateSnapshot } from '@shared/update'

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
  lang: {
    /** 同步取到，页面第一帧就是正确的语言 */
    initial: ipcRenderer.sendSync(IPC.langGet) as LangState,
    set: (setting: LangSetting): Promise<LangState> => ipcRenderer.invoke(IPC.langSet, setting),
    onState: (cb: (s: LangState) => void): (() => void) => subscribe(IPC.langState, cb)
  },
  log: {
    /** 自定义光标图像解码失败（按箭头画），记到主进程日志 */
    badCursorImages: (ids: number[]): void => ipcRenderer.send(IPC.logBadCursorImages, ids)
  },
  export: {
    chooseOutput: (defaultName: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.exportChooseOutput, defaultName),
    open: (path: string): Promise<number> => ipcRenderer.invoke(IPC.exportOpen, path),
    write: (id: number, position: number, bytes: Uint8Array): Promise<void> =>
      ipcRenderer.invoke(IPC.exportWrite, id, position, bytes),
    close: (id: number): Promise<void> => ipcRenderer.invoke(IPC.exportClose, id),
    abort: (id: number): Promise<void> => ipcRenderer.invoke(IPC.exportAbort, id),
    reveal: (path: string): Promise<void> => ipcRenderer.invoke(IPC.exportReveal, path),
    report: (path: string, ok: boolean): Promise<void> => ipcRenderer.invoke(IPC.exportReport, path, ok)
  },
  update: {
    getState: (): Promise<UpdateSnapshot> => ipcRenderer.invoke(IPC.updateGetState),
    check: (): Promise<void> => ipcRenderer.invoke(IPC.updateCheck),
    download: (): Promise<void> => ipcRenderer.invoke(IPC.updateDownload),
    cancel: (): Promise<void> => ipcRenderer.invoke(IPC.updateCancel),
    install: (): Promise<UpdateInstallResult> => ipcRenderer.invoke(IPC.updateInstall),
    skip: (version: string): Promise<void> => ipcRenderer.invoke(IPC.updateSkip, version),
    openRelease: (): Promise<void> => ipcRenderer.invoke(IPC.updateOpenRelease),
    setPrefs: (patch: Partial<UpdatePrefs>): Promise<UpdatePrefs> => ipcRenderer.invoke(IPC.updateSetPrefs, patch),
    onState: (cb: (s: UpdateSnapshot) => void): (() => void) => subscribe(IPC.updateState, cb),
    getBusy: (): Promise<UpdateBusy> => ipcRenderer.invoke(IPC.updateGetBusy),
    onBusy: (cb: (b: UpdateBusy) => void): (() => void) => subscribe(IPC.updateBusy, cb)
  },
  notify: {
    getState: (): Promise<NotifySnapshot> => ipcRenderer.invoke(IPC.notifyGetState),
    setPrefs: (patch: Partial<NotifyPrefs>): Promise<NotifyPrefs> => ipcRenderer.invoke(IPC.notifySetPrefs, patch),
    openSettings: (): Promise<void> => ipcRenderer.invoke(IPC.notifyOpenSettings),
    onState: (cb: (s: NotifySnapshot) => void): (() => void) => subscribe(IPC.notifyState, cb)
  },
  /** 设置窗口与更新小窗 */
  appWindows: {
    open: (view: AppWindowView): Promise<void> => ipcRenderer.invoke(IPC.windowOpen, view),
    close: (): Promise<void> => ipcRenderer.invoke(IPC.windowClose),
    /** 页面内容准备好了，可以显示 */
    ready: (): Promise<void> => ipcRenderer.invoke(IPC.windowReady),
    /** 更新小窗按内容调整高度 */
    setHeight: (height: number): Promise<void> => ipcRenderer.invoke(IPC.windowHeight, height),
    /** 只打开 https 地址 */
    openExternal: (url: string): Promise<void> => ipcRenderer.invoke(IPC.windowOpenExternal, url)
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
