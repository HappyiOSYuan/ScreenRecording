// 更新器接到应用上：运行环境、IPC。
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, net, shell } from 'electron'
import { APP_ID, APP_NAME } from '@shared/app'
import { onLangChange } from '@shared/i18n/core'
import { IPC } from '@shared/ipc'
import type { UpdateSnapshot } from '@shared/update'
import { log } from '../logger'
import { appBundleFromExe } from './updateLogic'
import { feedUrl, Updater, type UpdaterHost } from './Updater'
import { createWinBackend } from './winBackend'

export type UpdaterDeps = Pick<UpdaterHost, 'busy' | 'announce'> & {
  /** 状态变了（菜单、图标圆点跟着变） */
  changed(snapshot: UpdateSnapshot): void
}

export function initUpdater(deps: UpdaterDeps): Updater {
  // 下面这些环境变量只在未打包（开发 / 测试）时生效；打包版只访问 GitHub、只替换自己
  const devOnly = (name: string): string | undefined => (app.isPackaged ? undefined : process.env[name])
  const feed = feedUrl(devOnly('SCREENRECORDING_UPDATE_FEED'))
  const exe = app.getPath('exe')
  const updater = new Updater({
    ...deps,
    feed,
    fetch: ((url: string, init?: RequestInit) => net.fetch(url, init)) as typeof fetch,
    platform: process.platform,
    arch: process.arch === 'arm64' ? 'arm64' : 'x64',
    version: app.getVersion(),
    appName: APP_NAME,
    bundleId: APP_ID,
    enabled: app.isPackaged || !!feed,
    // 未打包时绝不能把开发用的 Electron.app 当作替换目标
    bundlePath: app.isPackaged ? appBundleFromExe(exe) : (devOnly('SCREENRECORDING_UPDATE_BUNDLE') ?? null),
    installDir: join(exe, '..'),
    downloadDir: devOnly('SCREENRECORDING_UPDATE_DIR') ?? join(app.getPath('temp'), 'screenrecording-update'),
    trashDir: devOnly('SCREENRECORDING_UPDATE_TRASH') ?? join(app.getPath('home'), '.Trash'),
    prefsFile: join(app.getPath('userData'), 'update-prefs.json'),
    stateFile: join(app.getPath('userData'), 'update-state.json'),
    pid: process.pid,
    relaunchArgs: app.commandLine.hasSwitch('user-data-dir') ? [`--user-data-dir=${app.getPath('userData')}`] : [],
    win: process.platform === 'win32' ? createWinBackend(feed, app.isPackaged) : undefined,
    quit: () => app.quit(),
    openExternal: (url) => void shell.openExternal(url),
    push: (snapshot) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(IPC.updateState, snapshot)
      deps.changed(snapshot)
    },
    warn: (message) => log.warn(message)
  })

  ipcMain.handle(IPC.updateGetState, () => updater.snapshot())
  ipcMain.handle(IPC.updateCheck, () => updater.check(false))
  ipcMain.handle(IPC.updateDownload, () => updater.download())
  ipcMain.handle(IPC.updateCancel, () => updater.cancel())
  ipcMain.handle(IPC.updateInstall, () => updater.install())
  ipcMain.handle(IPC.updateSkip, (_e, version: unknown) => {
    if (typeof version === 'string') updater.skip(version)
  })
  ipcMain.handle(IPC.updateOpenRelease, () => updater.openRelease())
  ipcMain.handle(IPC.updateSetPrefs, (_e, patch: unknown) => updater.setPrefs(patch))
  onLangChange(() => updater.push())
  updater.start()
  return updater
}
