// 窗口与菜单栏：HUD 控制条、倒计时、编辑器、权限引导，以及 Tray。
// 这里只管窗口本身的创建与管理；录制流程在 recorder/ipc.ts。
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, screen, shell, Tray } from 'electron'
import { APP_NAME } from '@shared/app'
import { IPC, type HudLayout, type HudMode, type RecorderStateInfo } from '@shared/ipc'
import { allowMediaRoot } from './media/protocol'

/**
 * Windows 上让窗口不被录进画面（WGC 没有按进程排除，靠窗口的内容保护）。
 * mac 不能调：mac 靠录制程序的 --exclude-pid 排除，setContentProtection 会让窗口在 mac 截图里变黑。
 */
function protectFromCapture(win: BrowserWindow): void {
  if (process.platform === 'win32') win.setContentProtection(true)
}

export type ViewName = 'hud' | 'countdown' | 'editor' | 'permissions'

// 控制条窗口 = 内容 + 阴影留白（阴影 0 18px 44px）。窗口底边贴 workArea 底边，内容底边距 workArea 底部 24（仿 QuickTime / ⌘⇧5，程序坞之上）；
// 上边留 28 给阴影，左右各 48。窗口必须整个落在 workArea 内（下方阴影因此被裁到 24px）。内容尺寸由渲染进程报告。
const HUD_PAD = { x: 48, top: 28, bottom: 24 }
const HUD_INITIAL = { width: 676, height: 52 } // 录制前横排长条（方向一）
const COUNTDOWN_SIZE = 280 // 圆 120px + 阴影留白
const COUNTDOWN_FROM = 3
const PERMISSIONS_SIZE = { width: 580, height: 378 } // 内容区尺寸（handoff §3.9：宽 580）

export interface TrayHandlers {
  onToggleHud(): void
  onStartRecording(): void
  onStopRecording(): void
  onOpenFolder(): void
  onQuit(): void
}

export interface WindowsOptions {
  /** 打开编辑器前放行该录制目录（media:// 与工程读写） */
  allowDir(dir: string): Promise<void>
  /** 开发/测试用：HUD 使用纯色不透明背景，便于检测它有没有被录进画面。仅未打包时生效 */
  hudTestColor?: string | null
}

export class Windows {
  private hud: BrowserWindow | null = null
  private hudMode: HudMode = 'card'
  /** 长条本身的宽度（渲染进程报告）；进入录制态时据此算出长条右边缘 */
  private hudMainWidth = 0
  /** 录制态下长条右边缘的屏幕 x（进入录制态时定下，之后窗口以它为准向左加宽/收窄） */
  private hudBarRight = 0
  /** 倒计时窗口是否被用户取消 */
  private countdownCancelled = false
  /** 控制条上一次摆放所在的显示器 */
  private hudDisplayId = -1
  private permissionsWin: BrowserWindow | null = null
  private countdownWin: BrowserWindow | null = null
  private readonly editors = new Set<BrowserWindow>()
  private tray: Tray | null = null

  constructor(private readonly options: WindowsOptions) {
    ipcMain.handle(IPC.hudLayout, (_e, layout: HudLayout): void => this.applyHudLayout(layout))
    ipcMain.handle(IPC.hudHide, (): void => {
      // 倒计时期间 Esc = 取消倒计时，长条留在原位；录制中不收起
      if (this.countdownWin) this.cancelCountdown()
      else if (this.hudMode !== 'recording') this.hideHud()
    })
    ipcMain.handle(IPC.hudInteractive, (_e, on: boolean): void => {
      this.getHud()?.setIgnoreMouseEvents(!on, { forward: true })
    })
    ipcMain.handle(IPC.permissionsStart, (): void => {
      const win = this.permissionsWin
      if (win && !win.isDestroyed()) win.close()
      this.triggerHudStart()
    })
  }

  // ---- 通用 ----

  private webPreferences(): Electron.WebPreferences {
    return {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  }

  private loadView(win: BrowserWindow, view: ViewName, params: Record<string, string> = {}): Promise<void> {
    const query = { view, ...params }
    const devUrl = process.env['ELECTRON_RENDERER_URL']
    if (devUrl) {
      const url = new URL(devUrl)
      for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v)
      return win.loadURL(url.toString())
    }
    return win.loadFile(join(__dirname, '../renderer/index.html'), { query })
  }

  /** 向所有窗口广播一条消息（渲染进程自己决定要不要听）。 */
  broadcast(channel: string, payload: unknown): void {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed()) w.webContents.send(channel, payload)
    }
  }

  // ---- HUD ----

  getHud(): BrowserWindow | null {
    return this.hud && !this.hud.isDestroyed() ? this.hud : null
  }

  /** 创建 HUD（只创建一次，之后显示/隐藏）。 */
  createHud(): BrowserWindow {
    const existing = this.getHud()
    if (existing) return existing
    const testColor = app.isPackaged ? null : (this.options.hudTestColor ?? null)
    // 窗口列表缩略图由录制程序写到这个目录（见 index.ts 的 thumbDir），渲染进程经 media:// 读取
    void allowMediaRoot(join(app.getPath('temp'), `${APP_NAME}-thumbs`))
    const size = this.hudWindowSize(HUD_INITIAL.width, HUD_INITIAL.height)
    const pos = this.positionFor(this.cursorDisplay(), size)
    const win = new BrowserWindow({
      width: size.width,
      height: size.height,
      x: pos.x,
      y: pos.y,
      frame: false,
      transparent: !testColor,
      backgroundColor: testColor ?? '#00000000',
      hasShadow: false,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      type: 'panel',
      title: APP_NAME,
      webPreferences: this.webPreferences()
    })
    protectFromCapture(win)
    win.setAlwaysOnTop(true, 'floating')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.on('page-title-updated', (e) => e.preventDefault())
    // 控制条不因失焦隐藏：用户切到其他 App 时仍可见（置顶 floating）；只由 ✕ / Esc / 再次点图标或 ⌘⇧2 / 开始录制收起
    win.on('closed', () => {
      if (this.hud === win) this.hud = null
    })
    this.hud = win
    void this.loadView(win, 'hud', testColor ? { testColor } : {})
    return win
  }

  private hudWindowSize(width: number, height: number): { width: number; height: number } {
    return { width: Math.ceil(width) + HUD_PAD.x * 2, height: Math.ceil(height) + HUD_PAD.top + HUD_PAD.bottom }
  }

  private cursorDisplay(): Electron.Display {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  }

  /** 录制中长条所在的显示器：沿用控制条上一次摆放的那台；它已被拔掉就退回鼠标所在的。 */
  private hudDisplay(): Electron.Display {
    const found = screen.getAllDisplays().find((d) => d.id === this.hudDisplayId)
    return found ?? this.cursorDisplay()
  }

  /** 窗口左上角：在该显示器 workArea 内水平居中、底边贴 workArea 底边（内容底边即距底 24），上不出 workArea。 */
  private positionFor(display: Electron.Display, size: { width: number; height: number }): { x: number; y: number } {
    const wa = display.workArea
    this.hudDisplayId = display.id
    const x = Math.round(wa.x + (wa.width - size.width) / 2)
    const y = wa.y + wa.height - size.height
    return { x: Math.max(wa.x, x), y: Math.max(wa.y, y) }
  }

  /** 录制态的窗口左上角：长条右边缘 = barRight（窗口里长条水平居中），底边贴 workArea 底边，整体夹在 workArea 内。 */
  private recordingPos(wa: Electron.Rectangle, size: { width: number; height: number }, main: number): { x: number; y: number } {
    const x = Math.round(this.hudBarRight - main / 2 - size.width / 2)
    return {
      x: Math.max(wa.x, Math.min(x, wa.x + wa.width - size.width)),
      y: Math.max(wa.y, wa.y + wa.height - size.height)
    }
  }

  /**
   * 渲染进程报告内容尺寸/形态：按形态摆放窗口。
   * 长条 / 出错卡：水平居中、底边贴 workArea 底边（窗口面板、提示向上长高，长条底边不动）。
   * 录制态：长条右边缘保持进入时的位置，多出来的计时区向左加宽，「停止」落在「开始录制」原处。
   */
  private applyHudLayout(layout: HudLayout): void {
    const win = this.getHud()
    if (!win) return
    const raw = this.hudWindowSize(layout.width, layout.height)
    const prevMode = this.hudMode
    const b = win.getBounds()
    // 形态不变：留在当前显示器；进入录制态：控制条原来所在的显示器；其余：鼠标所在显示器
    const display =
      layout.mode === prevMode
        ? screen.getDisplayMatching(b)
        : layout.mode === 'recording'
          ? this.hudDisplay()
          : this.cursorDisplay()
    this.hudDisplayId = display.id
    const wa = display.workArea
    const size = { width: Math.min(raw.width, wa.width), height: Math.min(raw.height, wa.height) }
    let pos: { x: number; y: number }
    if (layout.mode === 'recording') {
      if (prevMode !== 'recording') this.hudBarRight = b.x + b.width / 2 + this.hudMainWidth / 2
      pos = this.recordingPos(wa, size, layout.mainWidth)
    } else if (layout.mode === prevMode) {
      const cx = b.x + b.width / 2
      const bottom = b.y + b.height
      pos = {
        x: Math.max(wa.x, Math.min(Math.round(cx - size.width / 2), wa.x + wa.width - size.width)),
        y: Math.max(wa.y, Math.min(bottom - size.height, wa.y + wa.height - size.height))
      }
    } else {
      pos = this.positionFor(display, size)
    }
    this.hudMode = layout.mode
    this.hudMainWidth = layout.mainWidth
    win.setBounds({ ...pos, ...size })
  }

  /** 显示 HUD。focus=true（点菜单栏图标）时抢键盘焦点，Esc / Tab 才可用；启动时静默显示。 */
  showHud(focus = false): void {
    const win = this.createHud()
    // 每次显示都重新对准当前显示器的 workArea（显示器切换、程序坞大小/位置变化后位置会变）；尺寸沿用上一次布局
    const b = win.getBounds()
    const display = this.hudMode === 'recording' ? this.hudDisplay() : this.cursorDisplay()
    const pos =
      this.hudMode === 'recording'
        ? this.recordingPos(display.workArea, b, this.hudMainWidth)
        : this.positionFor(display, b)
    this.hudDisplayId = display.id
    win.setBounds({ ...pos, width: b.width, height: b.height })
    if (focus) {
      win.show()
      win.focus()
    } else win.showInactive()
  }

  hideHud(): void {
    this.getHud()?.hide()
  }

  toggleHud(): void {
    const win = this.getHud()
    if (win?.isVisible()) {
      // 录制中的长条不被菜单栏图标收起
      if (this.hudMode !== 'recording') win.hide()
      return
    }
    this.showHud(true)
  }

  /** 让 HUD 按它当前的选择开始录制（Tray 菜单「开始录制」、权限窗口「开始录制」用）。 */
  triggerHudStart(): void {
    this.showHud(true)
    this.getHud()?.webContents.send(IPC.hudTriggerStart)
  }

  // ---- 倒计时 ----

  /** 倒计时进行中则取消并返回 true（⌘⇧2 用）；否则返回 false。 */
  cancelCountdownIfActive(): boolean {
    if (!this.countdownWin) return false
    this.cancelCountdown()
    return true
  }

  /** Esc 取消倒计时：关掉倒计时窗口，showCountdown 随之抛错，录制流程中止。 */
  private cancelCountdown(): void {
    this.countdownCancelled = true
    const win = this.countdownWin
    if (win && !win.isDestroyed()) win.close()
  }

  /** 屏幕中央显示 3、2、1，结束后关闭窗口并 resolve；被取消则抛错。窗口不抢焦点、鼠标穿透。 */
  async showCountdown(): Promise<void> {
    this.countdownCancelled = false
    // 倒计时刚开始：用户刚点完我们的按钮，前台本来就是我们的 App。让控制条拿到键盘焦点，Esc 才随时能取消
    // （控制条是不激活面板，点按钮并不会让它成为键盘窗口）
    const hud = this.getHud()
    if (hud?.isVisible()) hud.focus()
    const wa = this.hudDisplay().workArea // 控制条所在（鼠标所在）的显示器
    const win = new BrowserWindow({
      width: COUNTDOWN_SIZE,
      height: COUNTDOWN_SIZE,
      x: Math.round(wa.x + (wa.width - COUNTDOWN_SIZE) / 2),
      y: Math.round(wa.y + (wa.height - COUNTDOWN_SIZE) / 2),
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      type: 'panel',
      title: APP_NAME,
      webPreferences: this.webPreferences()
    })
    this.countdownWin = win
    protectFromCapture(win)
    win.setAlwaysOnTop(true, 'screen-saver')
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
    win.setIgnoreMouseEvents(true)
    try {
      await this.loadView(win, 'countdown')
      win.showInactive()
      for (let n = COUNTDOWN_FROM; n >= 1; n--) {
        if (win.isDestroyed()) break
        win.webContents.send(IPC.countdownTick, n)
        await new Promise<void>((resolve) => {
          const t = setTimeout(resolve, 1000)
          win.once('closed', () => {
            clearTimeout(t)
            resolve()
          })
        })
      }
    } finally {
      if (!win.isDestroyed()) win.close()
      if (this.countdownWin === win) this.countdownWin = null
    }
    if (this.countdownCancelled) throw new Error('倒计时已取消')
  }

  // ---- 编辑器 ----

  async openEditor(dir: string): Promise<BrowserWindow> {
    await this.options.allowDir(dir)
    // 默认 1440×900、最小 1100×700；工作区更小（如 1280×713）时按工作区收缩
    const wa = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea
    const win = new BrowserWindow({
      width: Math.min(1440, wa.width),
      height: Math.min(900, wa.height),
      minWidth: Math.min(1100, wa.width),
      minHeight: Math.min(700, wa.height),
      title: APP_NAME,
      webPreferences: this.webPreferences()
    })
    protectFromCapture(win)
    win.on('page-title-updated', (e) => e.preventDefault())
    this.editors.add(win)
    win.on('closed', () => {
      this.editors.delete(win)
    })
    void this.loadView(win, 'editor', { dir })
    app.focus({ steal: true })
    win.show()
    return win
  }

  // ---- 权限引导 ----

  showPermissions(): void {
    if (this.permissionsWin && !this.permissionsWin.isDestroyed()) {
      this.permissionsWin.show()
      this.permissionsWin.focus()
      return
    }
    const win = new BrowserWindow({
      width: PERMISSIONS_SIZE.width,
      height: PERMISSIONS_SIZE.height,
      useContentSize: true,
      resizable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      title: '权限引导', // handoff 画板 17/18 的标题栏文字
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#161B24' : '#FFFFFF',
      webPreferences: this.webPreferences()
    })
    protectFromCapture(win)
    win.on('page-title-updated', (e) => e.preventDefault())
    win.on('closed', () => {
      if (this.permissionsWin === win) this.permissionsWin = null
    })
    this.permissionsWin = win
    void this.loadView(win, 'permissions')
    app.focus({ steal: true })
  }

  // ---- 菜单栏 ----

  createTray(handlers: TrayHandlers): void {
    const dir = app.isPackaged ? join(process.resourcesPath, 'tray') : join(app.getAppPath(), 'resources', 'tray')
    // mac：单色 template 图标（随菜单栏明暗着色）；Windows：彩色图标（trayWin.png 16px + trayWin@2x.png 32px）
    const icon = nativeImage.createFromPath(join(dir, process.platform === 'win32' ? 'trayWin.png' : 'trayTemplate.png'))
    if (process.platform !== 'win32') icon.setTemplateImage(true)
    const tray = new Tray(icon)
    tray.setToolTip(APP_NAME)
    tray.on('click', () => handlers.onToggleHud())
    this.tray = tray
    this.trayHandlers = handlers
    this.updateTray(null)
  }

  private trayHandlers: TrayHandlers | null = null

  /** 录制状态变化时重建右键菜单（「开始录制」与「停止录制」互换）。 */
  updateTray(info: RecorderStateInfo | null): void {
    const h = this.trayHandlers
    if (!this.tray || !h) return
    const recording = info?.state === 'recording'
    const busy = info?.state === 'starting' || info?.state === 'stopping'
    const menu = Menu.buildFromTemplate([
      recording
        ? { label: '停止录制', click: () => h.onStopRecording() }
        : { label: '开始录制', enabled: !busy, click: () => h.onStartRecording() },
      { label: '打开录制文件夹', click: () => h.onOpenFolder() },
      { type: 'separator' },
      { label: `退出 ${APP_NAME}`, click: () => h.onQuit() }
    ])
    this.tray.removeAllListeners('right-click')
    this.tray.on('right-click', () => this.tray?.popUpContextMenu(menu))
  }

  /** Dock 图标右键菜单（菜单栏图标被挤掉时的备用入口）。 */
  createDockMenu(handlers: Pick<TrayHandlers, 'onStartRecording' | 'onOpenFolder'>): void {
    if (process.platform !== 'darwin') return
    app.dock?.setMenu(
      Menu.buildFromTemplate([
        { label: '开始录制', click: () => handlers.onStartRecording() },
        { label: '打开录制文件夹', click: () => handlers.onOpenFolder() }
      ])
    )
  }

  openFolder(dir: string): void {
    void shell.openPath(dir)
  }
}
