// Windows：用 electron-updater 的 NsisUpdater 下载和安装。检查版本仍由 Updater 做（两平台一套）。
import type { CancellationToken, NsisUpdater } from 'electron-updater'
import type { WinBackend } from './Updater'

export function createWinBackend(feed: string | null, isPackaged: boolean): WinBackend {
  let updater: NsisUpdater | null = null
  let token: CancellationToken | null = null

  return {
    async download(onProgress): Promise<void> {
      const mod = await import('electron-updater')
      const { NsisUpdater, CancellationToken } = (mod as unknown as { default?: typeof mod }).default ?? mod
      // 打包版读 resources/app-update.yml（GitHub）；feed 只在未打包时有值
      const u = new NsisUpdater(feed ? { provider: 'generic', url: feed } : undefined)
      u.autoDownload = false
      // 什么时候安装由 Updater 决定（跳过的版本、录制中退出都不装）
      u.autoInstallOnAppQuit = false
      u.allowPrerelease = false
      u.logger = null
      if (!isPackaged) u.forceDevUpdateConfig = true
      u.on('download-progress', (p) => onProgress(p.transferred, p.total))
      token = new CancellationToken()
      const current = token
      try {
        const r = await u.checkForUpdates()
        if (!r?.isUpdateAvailable) throw new Error('no update available')
        await u.downloadUpdate(current)
      } catch (e) {
        if (current.cancelled) throw new DOMException('aborted', 'AbortError')
        throw e
      }
      updater = u
    },
    cancel(): void {
      token?.cancel()
    },
    install(relaunch): void {
      updater?.quitAndInstall(!relaunch, relaunch)
    }
  }
}
