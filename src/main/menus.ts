// 菜单栏 / 托盘、Dock、mac 顶部应用菜单的模板（纯函数，不依赖 electron 运行时）。
import { t } from '@shared/i18n/core'
import type { MenuItemConstructorOptions } from 'electron'

export interface TrayMenuState {
  platform: NodeJS.Platform
  appName: string
  recording: boolean
  /** 正在开始或收尾 */
  busy: boolean
  /** 可下载 / 已下载的新版本 */
  newVersion: string | null
}

export interface TrayMenuActions {
  startRecording(): void
  stopRecording(): void
  openFolder(): void
  openUpdate(): void
  openSettings(): void
  checkUpdates(): void
  quit(): void
}

export function trayTemplate(s: TrayMenuState, a: TrayMenuActions): MenuItemConstructorOptions[] {
  return [
    s.recording
      ? { label: t('停止录制'), click: () => a.stopRecording() }
      : { label: t('开始录制'), enabled: !s.busy, click: () => a.startRecording() },
    { label: t('打开录制文件夹'), click: () => a.openFolder() },
    { type: 'separator' },
    ...(s.newVersion ? [{ label: t('有新版本 {version}…', { version: s.newVersion }), click: () => a.openUpdate() }] : []),
    {
      label: t('设置…'),
      ...(s.platform === 'darwin' ? { accelerator: 'CmdOrCtrl+,' } : {}),
      click: () => a.openSettings()
    },
    { label: t('检查更新…'), click: () => a.checkUpdates() },
    { type: 'separator' },
    { label: t('退出 {app}', { app: s.appName }), click: () => a.quit() }
  ]
}

export function dockTemplate(a: Pick<TrayMenuActions, 'startRecording' | 'openFolder' | 'openSettings'>): MenuItemConstructorOptions[] {
  return [
    { label: t('开始录制'), click: () => a.startRecording() },
    { label: t('打开录制文件夹'), click: () => a.openFolder() },
    { label: t('设置…'), click: () => a.openSettings() }
  ]
}

/** mac 顶部菜单。编辑、窗口两组保留系统角色，⌘C/⌘V/⌘W 等照常可用；页面自己的快捷键不在这里。 */
export function appMenuTemplate(
  appName: string,
  a: Pick<TrayMenuActions, 'openSettings' | 'checkUpdates'>
): MenuItemConstructorOptions[] {
  return [
    {
      label: appName,
      submenu: [
        { role: 'about', label: t('关于 {app}', { app: appName }) },
        { type: 'separator' },
        { label: t('设置…'), accelerator: 'CmdOrCtrl+,', click: () => a.openSettings() },
        { label: t('检查更新…'), click: () => a.checkUpdates() },
        { type: 'separator' },
        { role: 'hide', label: t('隐藏 {app}', { app: appName }) },
        { role: 'quit', label: t('退出 {app}', { app: appName }) }
      ]
    },
    {
      label: t('编辑'),
      submenu: [
        { role: 'undo', label: t('撤销') },
        { role: 'redo', label: t('重做') },
        { type: 'separator' },
        { role: 'cut', label: t('剪切') },
        { role: 'copy', label: t('拷贝') },
        { role: 'paste', label: t('粘贴') },
        { role: 'selectAll', label: t('全选') }
      ]
    },
    {
      label: t('窗口', { ctx: 'menu' }),
      submenu: [
        { role: 'minimize', label: t('最小化') },
        { role: 'close', label: t('关闭') }
      ]
    }
  ]
}
