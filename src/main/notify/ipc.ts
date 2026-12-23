// 系统通知接到应用上。
import { appendFileSync } from 'node:fs'
import { app, BrowserWindow, ipcMain, Notification, shell } from 'electron'
import { IPC } from '@shared/ipc'
import { log } from '../logger'
import { Notifier, type Note, type NotifierHost } from './Notifier'

/** 通知对象要留着引用，被回收后点击就没反应了 */
const shown = new Map<Note['kind'], Notification>()

function showSystem(note: Note, click: () => void, failed: (error: string) => void): void {
  shown.get(note.kind)?.close()
  const n = new Notification({ title: note.title, body: note.body })
  n.on('click', click)
  n.on('failed', (_e, error) => {
    log.warn(`notify: 弹通知失败：${String(error)}`)
    failed(String(error))
  })
  shown.set(note.kind, n)
  n.show()
}

/**
 * 开发版测试用（未打包才生效）：SCREENRECORDING_TEST_NOTIFY_LOG=<文件> 时不弹系统通知，
 * 每条记一行 JSON，并放进 globalThis.__testNotifications（带 click，e2e 里可以模拟点击）。
 */
function recorder(file: string): NotifierHost['show'] {
  const list: (Note & { click: () => void })[] = []
  ;(globalThis as { __testNotifications?: typeof list }).__testNotifications = list
  return (note, click) => {
    list.push({ ...note, click })
    appendFileSync(file, `${JSON.stringify(note)}\n`)
  }
}

export type NotifierActions = Pick<NotifierHost, 'openUpdate' | 'showHud'>

export function initNotifier(actions: NotifierActions): Notifier {
  const testLog = app.isPackaged ? undefined : process.env['SCREENRECORDING_TEST_NOTIFY_LOG']
  const notifier = new Notifier({
    ...actions,
    dir: app.getPath('userData'),
    supported: () => !!testLog || Notification.isSupported(),
    show: testLog ? recorder(testLog) : showSystem,
    push: (snapshot) => {
      for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(IPC.notifyState, snapshot)
    },
    reveal: (path) => shell.showItemInFolder(path)
  })
  ipcMain.handle(IPC.notifyGetState, () => notifier.snapshot())
  ipcMain.handle(IPC.notifySetPrefs, (_e, patch: unknown) => notifier.setPrefs(patch))
  ipcMain.handle(IPC.notifyOpenSettings, () =>
    shell.openExternal(
      process.platform === 'win32' ? 'ms-settings:notifications' : 'x-apple.systempreferences:com.apple.Notifications-Settings.extension'
    )
  )
  return notifier
}
