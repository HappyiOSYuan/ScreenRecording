// 把 RecorderService 接到 IPC，并编排录制流程：
// 权限检查 → 倒计时 → start → …… → stop → 隐藏 HUD → 打开编辑器。
import { t } from '@shared/i18n/core'
import { ipcMain, shell } from 'electron'
import {
  IPC,
  type BeginOptions,
  type BeginResult,
  type PermissionKind,
  type PermissionStatus,
  type RecorderStateInfo,
  type SourceList
} from '@shared/ipc'
import { micProblem, type MicProblem } from '@shared/mic'
import { log } from '../logger'
import type { RecorderService, SessionResult } from './RecorderService'

/** 流程需要的窗口能力（由 windows.ts 的 Windows 实现）。 */
export interface RecorderUi {
  showCountdown(): Promise<void>
  showPermissions(): void
  hideHud(): void
  openEditor(dir: string, freshRecording?: boolean): Promise<unknown>
  broadcast(channel: string, payload: unknown): void
}

const WINDOWS_MIC_SETTINGS_URL = 'ms-settings:privacy-microphone'

const SETTINGS_URL: Record<PermissionKind, string> = {
  screen: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone'
}

const KINDS: readonly PermissionKind[] = ['screen', 'accessibility', 'microphone']

export interface RecorderFlow {
  begin(options: BeginOptions): Promise<BeginResult>
  stop(): Promise<SessionResult>
  /** 正在开始（权限检查、倒计时）或录制 / 收尾中 */
  isBusy(): boolean
}

export function registerRecorderIpc(service: RecorderService, ui: RecorderUi, thumbDir: string): RecorderFlow {
  let beginning = false
  /** 缺辅助功能权限时只拦一次（每次应用启动）：之后照常录，只是没有点击和按键 */
  let accessibilityPrompted = false

  async function begin(options: BeginOptions): Promise<BeginResult> {
    if (beginning || (service.state !== 'idle' && service.state !== 'error')) return { started: false, reason: 'busy' }
    beginning = true
    let unlock: (() => void) | undefined
    try {
      unlock = await service.lockListing()
      const perms = await service.permissions()
      // Windows 没有「屏幕录制」权限：录制程序报什么都不拦
      if (process.platform !== 'win32' && !perms.screen) {
        ui.showPermissions()
        return { started: false, reason: 'permission' }
      }
      // 授权失效时录制程序收不到点击和按键（自动缩放失效），开始前提醒一次
      if (process.platform === 'darwin' && !perms.accessibility && !accessibilityPrompted) {
        accessibilityPrompted = true
        ui.showPermissions()
        return { started: false, reason: 'permission' }
      }
      // 先授权再录：授权框在录制中弹出会打断 ScreenCaptureKit 的流（-3805）
      let mic = options.mic
      let micSkipped: MicProblem | undefined
      if (mic) {
        let current = perms
        if (current.microphone === 'notDetermined') {
          try {
            current = await service.requestPermission('microphone')
          } catch (err) {
            log.warn(`请求麦克风权限失败：${String(err)}`)
          }
        }
        const problem = micProblem(current, process.platform) ?? (current.microphone === 'granted' ? null : 'unauthorized')
        if (problem) {
          mic = false
          micSkipped = problem
          log.info(
            problem === 'no-device'
              ? '没有麦克风设备，本次录制不含麦克风'
              : `麦克风未授权（${current.microphone}），本次录制不含麦克风`
          )
        }
      }
      if (service.state === 'error') service.reset()
      await ui.showCountdown()
      await service.start({ ...options, mic })
      return micSkipped ? { started: true, micSkipped } : { started: true }
    } finally {
      unlock?.()
      beginning = false
    }
  }

  const stop = (): Promise<SessionResult> => service.stop()

  service.on('state', (info: RecorderStateInfo) => ui.broadcast(IPC.recorderState, info))
  service.on('finished', (result: SessionResult) => {
    ui.hideHud()
    ui.openEditor(result.sessionDir, true).catch((err: unknown) => log.error(`打开编辑器失败：${String(err)}`))
  })

  ipcMain.handle(IPC.recorderSources, (): Promise<SourceList> => service.listSources(thumbDir))
  ipcMain.handle(IPC.recorderPermissions, (): Promise<PermissionStatus> => service.permissions())
  ipcMain.handle(IPC.recorderRequestPermission, (_e, kind: PermissionKind): Promise<PermissionStatus> => {
    if (!KINDS.includes(kind)) throw new Error(t('未知权限 {kind}', { kind: String(kind) }))
    return service.requestPermission(kind)
  })
  ipcMain.handle(IPC.recorderOpenSettings, (_e, kind: PermissionKind): Promise<void> => {
    if (!KINDS.includes(kind)) throw new Error(t('未知权限 {kind}', { kind: String(kind) }))
    // Windows 只有麦克风隐私页可跳
    return shell.openExternal(process.platform === 'win32' ? WINDOWS_MIC_SETTINGS_URL : SETTINGS_URL[kind])
  })
  ipcMain.handle(IPC.recorderBegin, (_e, options: BeginOptions): Promise<BeginResult> => begin(options))
  ipcMain.handle(IPC.recorderStop, async (): Promise<void> => {
    await stop()
  })
  ipcMain.handle(IPC.recorderOpenSaved, async (): Promise<void> => {
    const dir = service.getInfo().sessionDir
    if (!dir) throw new Error(t('没有可打开的录制内容'))
    await ui.openEditor(dir)
  })
  ipcMain.handle(IPC.recorderGetState, (): RecorderStateInfo => service.getInfo())

  const isBusy = (): boolean => beginning || (service.state !== 'idle' && service.state !== 'error')

  return { begin, stop, isBusy }
}
