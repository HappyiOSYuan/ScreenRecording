// 设置窗口与更新小窗：各只有一个，再次打开时聚焦已有的。页面加载好再显示。
import { join } from 'node:path'
import { BrowserWindow, ipcMain, nativeTheme, screen, shell } from 'electron'
import { APP_NAME } from '@shared/app'
import type { AppWindowView, UpdateBusy } from '@shared/appWindows'
import { onLangChange, t } from '@shared/i18n/core'
import { IPC } from '@shared/ipc'
import { httpsUrl } from '@shared/markdown'

const SIZE = { settings: { width: 560, height: 576 }, update: { width: 420, height: 274 } }
const UPDATE_HEIGHT = { min: 148, max: 380 }
const TITLEBAR = 38
/** 页面迟迟没报告准备好时也显示出来 */
const SHOW_TIMEOUT_MS = 4000
const BUSY_POLL_MS = 250

export interface AppWindowsHost {
  load(win: BrowserWindow, view: AppWindowView): Promise<void>
  /** 更新小窗现在有内容可显示 */
  hasUpdateDialog(): boolean
  /** 正在退出且编辑器还要询问是否保存：先别关这两个窗口，用户可能取消退出 */
  quitPending(): boolean
  busy(): UpdateBusy
}

const title = (view: AppWindowView): string => (view === 'settings' ? t('设置') : t('应用更新', { ctx: 'title' }))

/** 与页面底色一致（tokens.css），显示前不闪白 */
function colors(view: AppWindowView): { background: string; bar: string; symbol: string } {
  const dark = nativeTheme.shouldUseDarkColors
  const surface = dark ? '#161b24' : '#ffffff'
  const canvas = dark ? '#0e1117' : '#f6f8fb'
  return { background: view === 'settings' ? canvas : surface, bar: surface, symbol: dark ? '#f8fafc' : '#0f172a' }
}

export class AppWindows {
  private readonly windows = new Map<AppWindowView, BrowserWindow>()
  private readonly ready = new Set<BrowserWindow>()
  private busyTimer: ReturnType<typeof setInterval> | null = null
  private lastBusy: UpdateBusy = null

  constructor(private readonly host: AppWindowsHost) {
    onLangChange(() => {
      for (const [view, win] of this.windows) if (!win.isDestroyed()) win.setTitle(title(view))
    })
    nativeTheme.on('updated', () => {
      for (const [view, win] of this.windows) {
        if (win.isDestroyed()) continue
        const c = colors(view)
        win.setBackgroundColor(c.background)
        if (process.platform === 'win32') win.setTitleBarOverlay({ color: c.bar, symbolColor: c.symbol, height: TITLEBAR - 1 })
      }
    })
    ipcMain.handle(IPC.windowOpen, (_e, view: unknown) => {
      if (view === 'settings') this.openSettings()
      else if (view === 'update') this.openUpdate()
    })
    ipcMain.handle(IPC.windowClose, (e) => this.sender(e.sender)?.[1].close())
    ipcMain.handle(IPC.windowReady, (e) => {
      const found = this.sender(e.sender)
      if (found) this.present(found[1])
    })
    ipcMain.handle(IPC.windowHeight, (e, height: unknown) => {
      const found = this.sender(e.sender)
      if (found?.[0] === 'update' && typeof height === 'number' && Number.isFinite(height)) this.resizeUpdate(found[1], height)
    })
    ipcMain.handle(IPC.windowOpenExternal, (_e, raw: unknown) => {
      const url = httpsUrl(raw)
      if (url) void shell.openExternal(url)
    })
    ipcMain.handle(IPC.updateGetBusy, () => this.host.busy())
  }

  private sender(contents: Electron.WebContents): [AppWindowView, BrowserWindow] | null {
    for (const [view, win] of this.windows) if (!win.isDestroyed() && win.webContents === contents) return [view, win]
    return null
  }

  get(view: AppWindowView): BrowserWindow | null {
    const win = this.windows.get(view)
    return win && !win.isDestroyed() ? win : null
  }

  openSettings(): void {
    this.open('settings')
  }

  /** 没有可显示的更新内容时改开设置窗口（在那里看检查结果）。 */
  openUpdate(): void {
    this.open(this.host.hasUpdateDialog() ? 'update' : 'settings')
  }

  private present(win: BrowserWindow): void {
    this.ready.add(win)
    if (win.isDestroyed() || win.isVisible()) return
    win.show()
    win.focus()
  }

  private open(view: AppWindowView): void {
    const existing = this.get(view)
    if (existing) {
      if (!this.ready.has(existing)) return // 还在加载，准备好了自会显示
      if (existing.isMinimized()) existing.restore()
      existing.show()
      existing.focus()
      return
    }
    const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const width = Math.min(SIZE[view].width, wa.width)
    const height = Math.min(SIZE[view].height, wa.height)
    const c = colors(view)
    const win = new BrowserWindow({
      width,
      height,
      x: Math.round(wa.x + (wa.width - width) / 2),
      y: Math.round(wa.y + (wa.height - height) / 2),
      useContentSize: true,
      resizable: false,
      maximizable: false,
      fullscreenable: false,
      show: false,
      title: title(view),
      backgroundColor: c.background,
      // 标题栏由页面画（38px），窗口按钮仍是系统的
      titleBarStyle: 'hidden',
      ...(process.platform === 'darwin'
        ? { trafficLightPosition: { x: 12, y: 12 } }
        : { titleBarOverlay: { color: c.bar, symbolColor: c.symbol, height: TITLEBAR - 1 }, autoHideMenuBar: true }),
      webPreferences: {
        preload: join(__dirname, '../preload/index.js'),
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false
      }
    })
    win.on('page-title-updated', (e) => e.preventDefault())
    // 更新说明里的链接走 openExternal；任何页面内跳转、开新窗口都不允许
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.on('close', (e) => {
      if (this.host.quitPending()) e.preventDefault()
    })
    win.on('closed', () => {
      this.ready.delete(win)
      if (this.windows.get(view) === win) this.windows.delete(view)
      if (view === 'update') this.watchBusy(false)
    })
    this.windows.set(view, win)
    if (view === 'update') this.watchBusy(true)
    const timer = setTimeout(() => this.present(win), SHOW_TIMEOUT_MS)
    win.once('closed', () => clearTimeout(timer))
    this.host.load(win, view).catch(() => this.present(win))
  }

  /** 高度随内容变：宽度和顶边不动，整个窗口留在工作区内。 */
  private resizeUpdate(win: BrowserWindow, wanted: number): void {
    const b = win.getContentBounds()
    const wa = screen.getDisplayMatching(b).workArea
    const height = Math.min(wa.height, Math.max(UPDATE_HEIGHT.min, Math.min(UPDATE_HEIGHT.max, Math.ceil(wanted))))
    const y = Math.max(wa.y, Math.min(b.y, wa.y + wa.height - height))
    if (height !== b.height || y !== b.y) win.setContentBounds({ x: b.x, y, width: SIZE.update.width, height })
  }

  /** 更新小窗开着时，录制 / 导出状态一变就告诉它。 */
  private watchBusy(on: boolean): void {
    if (this.busyTimer) clearInterval(this.busyTimer)
    this.busyTimer = null
    if (!on) return
    this.lastBusy = this.host.busy()
    this.busyTimer = setInterval(() => {
      const busy = this.host.busy()
      if (busy === this.lastBusy) return
      this.lastBusy = busy
      this.get('update')?.webContents.send(IPC.updateBusy, busy)
    }, BUSY_POLL_MS)
  }
}
