// 窗口与菜单栏：HUD 控制条、倒计时、编辑器、权限引导，以及 Tray。
// 这里只管窗口本身的创建与管理；录制流程在 recorder/ipc.ts。
import { onLangChange, t } from '@shared/i18n/core'
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain, Menu, nativeImage, nativeTheme, screen, shell, Tray } from 'electron'
import { APP_NAME } from '@shared/app'
import { IPC, type HudDragEnd, type HudLayout, type HudMode, type HudOrientation, type HudPlacement, type RecorderStateInfo } from '@shared/ipc'
import { EditorCloseGuard } from './editor/closeGuard'
import {
  anchorFromBounds,
  HUD_PAD,
  barBottomFromPointer,
  barSpan,
  clampBarBottom,
  RECORDING_RESERVE,
  reservedArea,
  convertAnchor,
  edgeProximity,
  isVertical,
  nextOrientation,
  placeHud,
  placeVertical,
  shouldSnapToDefault,
  sideOf,
  usableAnchor,
  verticalWindowSize,
  VERTICAL_MARGIN,
  windowSize,
  type HudAnchor,
  type VerticalAnchor
} from './hudPlacement'
import { allowMediaRoot } from './media/protocol'
import { appMenuTemplate, dockTemplate, trayTemplate, type TrayMenuActions } from './menus'

/**
 * Windows 上让窗口不被录进画面（只用于 HUD 和倒计时；编辑器、权限窗口不设，否则用户截图/共享屏幕时它们会变黑。WGC 没有按进程排除，靠窗口的内容保护）。
 * mac 不能调：mac 靠录制程序的 --exclude-pid 排除，setContentProtection 会让窗口在 mac 截图里变黑。
 */
function protectFromCapture(win: BrowserWindow): void {
  if (process.platform === 'win32') win.setContentProtection(true)
}

/**
 * 设置控制条窗口 bounds。Windows 上 Electron 在两台缩放比例不同的显示器之间用 setBounds 移动窗口时，
 * 第一次可能按旧显示器的缩放换算出错误的尺寸/位置：目标位置所在显示器的缩放与窗口当前所在的不同，就再设置一次。
 */
function setHudBounds(win: BrowserWindow, r: Electron.Rectangle): void {
  const from = process.platform === 'win32' ? screen.getDisplayMatching(win.getBounds()).scaleFactor : 0
  win.setBounds(r)
  if (process.platform === 'win32' && screen.getDisplayMatching(r).scaleFactor !== from) win.setBounds(r)
}

export type ViewName = 'hud' | 'countdown' | 'editor' | 'permissions' | 'settings' | 'update'

// 控制条窗口 = 内容 + 阴影留白（HUD_PAD，见 hudPlacement.ts）。内容尺寸由渲染进程报告。
const HUD_INITIAL = { width: 676, height: 52 } // 录制前横排长条（方向一）
const COUNTDOWN_SIZE = 280 // 圆 120px + 阴影留白
const COUNTDOWN_FROM = 3
// 内容区尺寸（handoff §3.9：宽 580）。mac 多出的高度给「辅助功能」行下面的重新添加提示；Windows 只有麦克风一行
const PERMISSIONS_SIZE = { width: 580, height: process.platform === 'win32' ? 378 : 404 }

export interface TrayHandlers {
  onToggleHud(): void
  onStartRecording(): void
  onStopRecording(): void
  onOpenFolder(): void
  onQuit(): void
  onOpenSettings(): void
  onOpenUpdate(): void
  onCheckUpdates(): void
}

type DockHandlers = Pick<TrayHandlers, 'onStartRecording' | 'onOpenFolder' | 'onOpenSettings'>

export interface WindowsOptions {
  /** 打开编辑器前放行该录制目录（media:// 与工程读写） */
  allowDir(dir: string): Promise<void>
  /** 开发/测试用：HUD 使用纯色不透明背景，便于检测它有没有被录进画面。仅未打包时生效 */
  hudTestColor?: string | null
  /** 录制根目录：删除新录制时只允许删它之下的目录 */
  recordingsRoot: string
}

export class Windows {
  private hud: BrowserWindow | null = null
  private hudMode: HudMode = 'card'
  /** 长条本身的宽度（渲染进程报告）；进入录制态时据此算出长条右边缘 */
  private hudMainWidth = 0
  /** 最近一次非录制形态（card / error）的长条宽度：录制态右边缘 ↔ 长条中点互相换算时用它，使两种形态的长条原地对齐 */
  private hudCardMainWidth = 0
  /** 录制态比 card 宽出多少（实测值）；card 形态左侧据此留空间 */
  private hudRecordingExtra = 0
  /**
   * 控制条的锚点（见 hudPlacement.ts）：null = 默认位置（底部居中）。
   * 用户拖动后落定为新锚点；HUD 每次从隐藏变为显示都重置为 null，只在这一次显示期间保持。
   */
  private hudAnchor: HudAnchor | null = null
  /** 控制条朝向：拖动时按指针位置决定；每次从隐藏变为显示回到横排 */
  private hudOrientation: HudOrientation = 'horizontal'
  /** 竖排锚点（长条底边的屏幕 y、贴哪一侧）；仅竖排时有效 */
  private hudVAnchor: VerticalAnchor | null = null
  /** 竖排窗口被夹进工作区后，长条要反向补偿的位移（渲染进程据此平移长条） */
  private hudBarShift = 0
  /** 竖排长条自身的高度（最近一次上报；出错卡没有长条时据此换算长条中心） */
  private hudVBarHeight = 0
  /** 两种朝向各自最近一次上报的布局：朝向切换的瞬间先用它摆窗口，渲染进程随后上报新布局再校正 */
  private hudLastLayout: Record<'h' | 'v', HudLayout | null> = { h: null, v: null }
  /** 最近一次横排 card 形态的窗口尺寸：隐藏后再显示时先用它摆放（避免用上一次竖排的窗口尺寸闪一下） */
  private hudCardSize: Electron.Size | null = null
  /** 拖动中的状态 */
  private hudDrag: {
    /** 横排的拖动基准（锚点）与取基准时的位移；从竖排切回横排时重新取（长条以指针为中心） */
    h0: { x: number; bottom: number }
    dx0: number
    dy0: number
    /** 最近一次拖动请求的锚点（夹取之前）；吸附回默认位置按它判断，免得窄屏上被夹到边的位置恰好离中心 ≤ 80 而误吸附 */
    requested?: { x: number; bottom: number }
  } | null = null
  /** 最近一次拖动结束的靠边信息（竖排布局预留） */
  lastHudDragEnd: HudDragEnd | null = null
  /** 倒计时窗口是否被用户取消 */
  private countdownCancelled = false
  private permissionsWin: BrowserWindow | null = null
  private countdownWin: BrowserWindow | null = null
  private readonly editors = new Set<BrowserWindow>()
  private tray: Tray | null = null
  private readonly closeGuard: EditorCloseGuard

  constructor(private readonly options: WindowsOptions) {
    this.closeGuard = new EditorCloseGuard(options.recordingsRoot)
    onLangChange(() => this.relocalize())
    ipcMain.handle(IPC.hudLayout, (_e, layout: HudLayout): HudPlacement => this.applyHudLayout(layout))
    ipcMain.handle(IPC.hudHide, (): void => {
      // 倒计时期间 Esc = 取消倒计时，长条留在原位；录制中不收起
      if (this.countdownWin) this.cancelCountdown()
      else if (this.hudMode !== 'recording') this.hideHud()
    })
    ipcMain.on(IPC.hudDragStart, (): void => this.startHudDrag())
    ipcMain.on(IPC.hudDragMove, (_e, dx: number, dy: number, px?: number, py?: number): void =>
      this.dragHud(Number(dx), Number(dy), typeof px === 'number' && typeof py === 'number' ? { x: px, y: py } : null)
    )
    ipcMain.handle(IPC.hudDragEnd, (): HudDragEnd => this.endHudDrag())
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

  loadView(win: BrowserWindow, view: ViewName, params: Record<string, string> = {}): Promise<void> {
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
    const size = windowSize(HUD_INITIAL.width, HUD_INITIAL.height)
    const pos = placeHud({ mode: 'card', anchor: null, size, mainWidth: HUD_INITIAL.width, display: this.cursorDisplay() })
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

  private cursorDisplay(): Electron.Display {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  }

  /** 控制条当前所在的显示器：锚点所在的那台；没有锚点（默认位置）时看窗口位置，最后退回鼠标所在的。 */
  private hudDisplay(): Electron.Display {
    if (isVertical(this.hudOrientation) && this.hudVAnchor) {
      const v = this.hudVAnchor
      const byV = screen.getAllDisplays().find((d) => d.id === v.displayId)
      if (byV) return byV
    }
    const anchor = usableAnchor(this.hudAnchor, screen.getAllDisplays().map((d) => d.id))
    const byAnchor = anchor ? screen.getAllDisplays().find((d) => d.id === anchor.displayId) : undefined
    if (byAnchor) return byAnchor
    const win = this.getHud()
    return win ? screen.getDisplayMatching(win.getBounds()) : this.cursorDisplay()
  }

  /** 最近一次告诉渲染进程的补偿位移（变了才推送） */
  private sentShift = 0

  private placement(): HudPlacement {
    this.sentShift = this.hudBarShift
    return { orientation: this.hudOrientation, barShift: this.hudBarShift }
  }

  private sendPlacement(): void {
    const win = this.getHud()
    if (win) win.webContents.send(IPC.hudPlacement, this.placement())
  }

  /**
   * 渲染进程报告内容尺寸/形态：按锚点摆放窗口。
   * 横排 card / error：长条水平中点 + 底边固定（窗口面板、提示向上长高，长条底边不动）。
   * 横排 recording：长条右边缘 + 底边固定，多出来的计时区向左加宽，「停止」落在「开始录制」原处。
   * 竖排：窗口紧贴屏幕左 / 右边，长条底边固定、向上加高（见 hudPlacement.ts）。
   * 返回当前朝向与补偿位移；上报的朝向与主进程不一致（切换瞬间的旧布局）时只回复，不摆窗口。
   */
  private applyHudLayout(layout: HudLayout): HudPlacement {
    const win = this.getHud()
    if (!win) return this.placement()
    const vertical = isVertical(this.hudOrientation)
    if (layout.orientation !== this.hudOrientation) return this.placement() // 切换瞬间的旧布局：只回复新朝向，渲染进程随后上报新布局
    if (vertical) {
      this.hudLastLayout.v = layout
      this.hudMode = layout.mode
      if (layout.mode !== 'error' && layout.barHeight > 0) this.hudVBarHeight = layout.barHeight
      this.placeVerticalHud(win, layout)
      return this.placement()
    }
    this.hudLastLayout.h = layout
    this.hudBarShift = 0
    const prevMode = this.hudMode
    const b = win.getBounds()
    const ids = screen.getAllDisplays().map((d) => d.id)
    let anchor = usableAnchor(this.hudAnchor, ids)
    if (layout.mode !== prevMode) {
      // 形态切换：把锚点换算成新形态的含义。默认位置（null）进入录制态时，先按当前窗口位置定下来
      if (!anchor && layout.mode === 'recording') {
        anchor = anchorFromBounds(prevMode, b, this.hudCardMainWidth || this.hudMainWidth, screen.getDisplayMatching(b).id)
      }
      if (anchor) anchor = convertAnchor(anchor, prevMode, layout.mode, this.hudCardMainWidth || this.hudMainWidth)
    }
    this.hudAnchor = anchor
    const display = anchor ? (screen.getAllDisplays().find((d) => d.id === anchor.displayId) ?? screen.getDisplayMatching(b)) : screen.getDisplayMatching(b)
    this.hudMode = layout.mode
    this.hudMainWidth = layout.mainWidth
    if (layout.mode !== 'recording') this.hudCardMainWidth = layout.mainWidth
    else if (this.hudCardMainWidth > 0) this.hudRecordingExtra = Math.max(this.hudRecordingExtra, layout.mainWidth - this.hudCardMainWidth)
    const size = windowSize(layout.width, layout.height)
    if (layout.mode === 'card') this.hudCardSize = size
    setHudBounds(
      win,
      placeHud({
        mode: layout.mode,
        anchor,
        size,
        mainWidth: layout.mainWidth,
        display,
        reserveLeft: this.reserveLeft()
      })
    )
    return this.placement()
  }

  /** 竖排摆放：按竖排锚点（长条底边）算窗口 bounds，并记下长条补偿位移。 */
  private placeVerticalHud(win: BrowserWindow, layout: HudLayout): void {
    const v = this.hudVAnchor
    const side = sideOf(this.hudOrientation)
    if (!v || !side) return
    const display = screen.getAllDisplays().find((d) => d.id === v.displayId) ?? screen.getDisplayMatching(win.getBounds())
    const error = layout.mode === 'error'
    // 出错卡没有长条：以长条原来的纵向中心为中心摆放
    const barHeight = error ? layout.height : layout.barHeight || this.hudVBarHeight
    const bottom = error ? v.bottom - this.hudVBarHeight / 2 + layout.height / 2 : v.bottom
    const r = placeVertical({
      side,
      bottom,
      barHeight,
      barOffset: error ? 0 : layout.barOffset,
      size: verticalWindowSize(layout.width, layout.height),
      wa: display.workArea
    })
    this.hudBarShift = r.barShift
    setHudBounds(win, r.rect)
  }

  private reserveLeft(): number {
    return Math.max(RECORDING_RESERVE, this.hudRecordingExtra + 8)
  }

  /** 渲染进程还没报告过布局（慢机器 / 窗口刚显示）时，长条宽度按窗口宽度减阴影留白估算，免得宽度为 0 时贴边判定全错。 */
  private ensureMainWidth(win: BrowserWindow): void {
    if (this.hudMainWidth > 0) return
    this.hudMainWidth = Math.max(0, win.getBounds().width - HUD_PAD.x * 2)
    if (this.hudMode !== 'recording' && this.hudCardMainWidth <= 0) this.hudCardMainWidth = this.hudMainWidth
  }

  /** 拖动开始：记下横排的拖动基准（锚点）。 */
  private startHudDrag(): void {
    const win = this.getHud()
    if (!win) return
    this.ensureMainWidth(win)
    if (isVertical(this.hudOrientation)) {
      this.hudDrag = { h0: { x: 0, bottom: 0 }, dx0: 0, dy0: 0 }
      return
    }
    const b = win.getBounds()
    const a = anchorFromBounds(this.hudMode, b, this.hudMainWidth, screen.getDisplayMatching(b).id)
    this.hudDrag = { h0: { x: a.x, bottom: a.bottom }, dx0: 0, dy0: 0 }
  }

  /**
   * 拖动中：dx/dy 是相对按下点的位移；pointer 是指针的屏幕坐标（不给则保持当前朝向，只做横排移动）。
   * 指针离屏幕左 / 右边 ≤ 64 → 竖排（长条纵向中心跟随指针），竖排时指针离贴靠边 > 120 → 切回横排（带迟滞，见 nextOrientation）。
   */
  private dragHud(dx: number, dy: number, pointer: { x: number; y: number } | null): void {
    const win = this.getHud()
    const drag = this.hudDrag
    if (!win || !drag || !Number.isFinite(dx) || !Number.isFinite(dy)) return
    const ptr = pointer && Number.isFinite(pointer.x) && Number.isFinite(pointer.y) ? pointer : null
    const ptrDisplay = ptr ? screen.getDisplayNearestPoint({ x: Math.round(ptr.x), y: Math.round(ptr.y) }) : null
    let switched = false
    if (ptr && ptrDisplay) {
      const next = nextOrientation(this.hudOrientation, ptr.x, ptrDisplay.workArea)
      if (next !== this.hudOrientation) {
        switched = true
        this.hudOrientation = next
        if (next === 'horizontal') {
          // 切回横排：长条以指针为中心（水平中点 / 录制态的右边缘 + 底边在指针下方半个长条高度）
          const half = this.hudMainWidth / 2
          drag.h0 = { x: this.hudMode === 'recording' ? ptr.x + half : ptr.x, bottom: ptr.y + 26 }
          drag.dx0 = dx
          drag.dy0 = dy
          this.hudBarShift = 0
        }
      }
    }
    if (isVertical(this.hudOrientation)) {
      if (!ptr || !ptrDisplay) return
      const side = sideOf(this.hudOrientation)
      if (!side) return
      const barHeight = this.hudVBarHeight || (this.hudMode === 'recording' ? 367 : 323)
      const wa = ptrDisplay.workArea
      this.hudVAnchor = { side, bottom: clampBarBottom(barBottomFromPointer(ptr.y, barHeight), barHeight, wa), displayId: ptrDisplay.id }
      const last = this.hudLastLayout.v
      const layout: HudLayout =
        last && last.mode === this.hudMode
          ? last
          : { mode: this.hudMode, width: 350, height: barHeight, mainWidth: 80, orientation: this.hudOrientation, barHeight, barOffset: 0 }
      this.placeVerticalHud(win, layout)
      if (switched || this.hudBarShift !== this.sentShift) this.sendPlacement()
      return
    }
    // 横排：基准锚点 + 指针位移；窗口尺寸取当前（切换瞬间取上一次横排布局）
    const h = this.hudLastLayout.h
    const size = switched && h ? windowSize(h.width, h.height) : { width: win.getBounds().width, height: win.getBounds().height }
    const anchor = {
      x: drag.h0.x + (dx - drag.dx0),
      bottom: drag.h0.bottom + (dy - drag.dy0)
    }
    drag.requested = anchor
    const barCenterX = this.hudMode === 'recording' ? anchor.x - this.hudMainWidth / 2 : anchor.x
    const display = ptrDisplay ?? screen.getDisplayNearestPoint({ x: Math.round(barCenterX), y: Math.round(anchor.bottom) })
    const bounds = placeHud({
      mode: this.hudMode,
      anchor: { ...anchor, displayId: display.id },
      size,
      mainWidth: this.hudMainWidth,
      display,
      reserveLeft: this.reserveLeft()
    })
    setHudBounds(win, bounds)
    this.hudAnchor = anchorFromBounds(this.hudMode, bounds, this.hudMainWidth, display.id)
    if (switched) this.sendPlacement()
  }

  /** 拖动结束：当前位置成为新锚点；横排松手时靠近默认位置则吸附回去。返回朝向与靠边信息。 */
  private endHudDrag(): HudDragEnd {
    const win = this.getHud()
    const requested = this.hudDrag?.requested
    this.hudDrag = null
    if (!win) return { edge: 'none', distance: 0 }
    this.ensureMainWidth(win)
    if (isVertical(this.hudOrientation)) {
      const side = sideOf(this.hudOrientation)
      this.lastHudDragEnd = { edge: side ?? 'none', distance: VERTICAL_MARGIN, orientation: this.hudOrientation }
      return this.lastHudDragEnd
    }
    const b = win.getBounds()
    const display = screen.getDisplayMatching(b)
    let anchor: HudAnchor | null = anchorFromBounds(this.hudMode, b, this.hudMainWidth, display.id)
    if (shouldSnapToDefault(requested ? { ...anchor, ...requested } : anchor, this.hudMode, display.workArea, this.hudMainWidth)) {
      anchor = null
      setHudBounds(
        win,
        placeHud({ mode: this.hudMode, anchor: null, size: b, mainWidth: this.hudMainWidth, display, reserveLeft: this.reserveLeft() })
      )
    }
    this.hudAnchor = anchor
    const nb = win.getBounds()
    this.lastHudDragEnd = {
      ...edgeProximity(barSpan(nb, this.hudMainWidth), reservedArea(this.hudMode, display.workArea, this.reserveLeft())),
      orientation: 'horizontal'
    }
    return this.lastHudDragEnd
  }

  /**
   * 显示 HUD。focus=true（点菜单栏图标）时抢键盘焦点，Esc / Tab 才可用；启动时静默显示。
   * 从隐藏变为显示：回到默认位置（底部居中）；已经显示着（如倒计时、录制中再次触发）则保持用户拖动后的位置。
   */
  showHud(focus = false): void {
    const win = this.createHud()
    if (!win.isVisible()) {
      protectFromCapture(win) // 内容保护是窗口属性，每次显示前再确认一次（横竖切换 / 改尺寸 / 隐藏后再显示都不应丢失）
      this.hudAnchor = null
      this.hudVAnchor = null
      this.hudBarShift = 0
      const wasVertical = isVertical(this.hudOrientation)
      this.hudOrientation = 'horizontal' // 每次从隐藏变为显示都回到默认的横排底部居中
      this.hudMode = 'card' // 渲染进程隐藏期间回到 idle：按录制前长条摆放；尺寸稍后由布局报告校正
      if (wasVertical) this.sendPlacement()
    }
    const b = this.hudOrientation === 'horizontal' && this.hudCardSize && !win.isVisible() ? { ...win.getBounds(), ...this.hudCardSize } : win.getBounds()
    const anchor = usableAnchor(this.hudAnchor, screen.getAllDisplays().map((d) => d.id))
    this.hudAnchor = anchor
    // 显示器切换、程序坞大小/位置变化后位置会变：默认位置每次对准鼠标所在显示器的 workArea
    const display = anchor ? this.hudDisplay() : this.cursorDisplay()
    setHudBounds(
      win,
      placeHud({
        mode: this.hudMode,
        anchor,
        size: b,
        mainWidth: this.hudMainWidth || b.width - 96,
        display,
        reserveLeft: this.reserveLeft()
      })
    )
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
    if (this.countdownCancelled) throw new Error(t('倒计时已取消'))
  }

  // ---- 编辑器 ----

  /** 有编辑器正在导出 */
  isExporting(): boolean {
    return this.closeGuard.isExporting()
  }

  /** 正在退出且编辑器还要询问是否保存 */
  quitNeedsPrompt(): boolean {
    return this.closeGuard.quitNeedsPrompt()
  }

  /** 关闭询问里用户选择留下：退出作废 */
  onQuitCancelled(cb: () => void): void {
    this.closeGuard.onStay = cb
  }

  /** App 开始退出：编辑器关闭询问处理完后继续退出 */
  setQuitting(on: boolean): void {
    this.closeGuard.setQuitting(on)
  }

  /** freshRecording：由「录制结束自动打开」调用（此时才可能被当作新录制） */
  async openEditor(dir: string, freshRecording = false): Promise<BrowserWindow> {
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
    win.on('page-title-updated', (e) => e.preventDefault())
    this.editors.add(win)
    this.closeGuard.attach(win, dir, freshRecording)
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
      title: t('权限引导'), // handoff 画板 17/18 的标题栏文字
      backgroundColor: nativeTheme.shouldUseDarkColors ? '#161B24' : '#FFFFFF',
      webPreferences: this.webPreferences()
    })
    win.on('page-title-updated', (e) => e.preventDefault())
    win.on('closed', () => {
      if (this.permissionsWin === win) this.permissionsWin = null
    })
    this.permissionsWin = win
    void this.loadView(win, 'permissions')
    app.focus({ steal: true })
  }

  // ---- 菜单栏 ----

  private trayIcon(update: boolean): Electron.NativeImage {
    const dir = app.isPackaged ? join(process.resourcesPath, 'tray') : join(app.getAppPath(), 'resources', 'tray')
    // mac：单色 template 图标（随菜单栏明暗着色）；Windows：彩色图标。带圆点的一套表示有新版本
    const win = process.platform === 'win32'
    const file = win
      ? update
        ? nativeTheme.shouldUseDarkColors
          ? 'trayWinUpdateDark.png'
          : 'trayWinUpdate.png'
        : 'trayWin.png'
      : update
        ? 'trayUpdateTemplate.png'
        : 'trayTemplate.png'
    const icon = nativeImage.createFromPath(join(dir, file))
    if (!win) icon.setTemplateImage(true)
    return icon
  }

  createTray(handlers: TrayHandlers): void {
    const tray = new Tray(this.trayIcon(false))
    tray.setToolTip(APP_NAME)
    tray.on('click', () => handlers.onToggleHud())
    this.tray = tray
    this.trayHandlers = handlers
    nativeTheme.on('updated', () => {
      if (process.platform === 'win32' && this.newVersion) this.tray?.setImage(this.trayIcon(true))
    })
    this.updateTray(null)
  }

  private trayHandlers: TrayHandlers | null = null
  private trayInfo: RecorderStateInfo | null = null
  private newVersion: string | null = null
  private dockHandlers: DockHandlers | null = null
  /** 当前菜单栏菜单的内容（系统不提供读回，测试用） */
  trayLabels: string[] = []
  /** 当前图标是否带圆点 */
  trayHasDot = false

  private menuActions(h: TrayHandlers): TrayMenuActions {
    return {
      startRecording: () => h.onStartRecording(),
      stopRecording: () => h.onStopRecording(),
      openFolder: () => h.onOpenFolder(),
      openUpdate: () => h.onOpenUpdate(),
      openSettings: () => h.onOpenSettings(),
      checkUpdates: () => h.onCheckUpdates(),
      quit: () => h.onQuit()
    }
  }

  /** 切换语言：菜单栏、应用菜单、Dock 菜单、窗口标题立即换（页面里的文字由渲染进程自己更新）。 */
  private relocalize(): void {
    this.updateTray(this.trayInfo)
    this.createAppMenu()
    if (this.dockHandlers) this.createDockMenu(this.dockHandlers)
    if (this.permissionsWin && !this.permissionsWin.isDestroyed()) this.permissionsWin.setTitle(t('权限引导'))
  }

  /** 有可下载 / 已下载的新版本（null = 没有）：菜单里加一项，图标加圆点。 */
  setNewVersion(version: string | null): void {
    if (version === this.newVersion) return
    this.newVersion = version
    this.trayHasDot = version !== null
    this.tray?.setImage(this.trayIcon(this.trayHasDot))
    this.updateTray(this.trayInfo)
  }

  /** 录制状态或新版本变化时重建右键菜单。 */
  updateTray(info: RecorderStateInfo | null): void {
    this.trayInfo = info
    const h = this.trayHandlers
    if (!this.tray || !h) return
    const template = trayTemplate(
      {
        platform: process.platform,
        appName: APP_NAME,
        recording: info?.state === 'recording',
        busy: info?.state === 'starting' || info?.state === 'stopping',
        newVersion: this.newVersion
      },
      this.menuActions(h)
    )
    this.trayLabels = template.filter((i) => i.type !== 'separator').map((i) => i.label ?? '')
    const menu = Menu.buildFromTemplate(template)
    this.tray.removeAllListeners('right-click')
    this.tray.on('right-click', () => this.tray?.popUpContextMenu(menu))
  }

  /** mac 顶部应用菜单；Windows 没有菜单栏。 */
  createAppMenu(): void {
    const h = this.trayHandlers
    if (process.platform !== 'darwin' || !h) return
    Menu.setApplicationMenu(Menu.buildFromTemplate(appMenuTemplate(APP_NAME, this.menuActions(h))))
  }

  /** Dock 图标右键菜单（菜单栏图标被挤掉时的备用入口）。 */
  createDockMenu(handlers: DockHandlers): void {
    if (process.platform !== 'darwin') return
    this.dockHandlers = handlers
    app.dock?.setMenu(
      Menu.buildFromTemplate(
        dockTemplate({
          startRecording: () => handlers.onStartRecording(),
          openFolder: () => handlers.onOpenFolder(),
          openSettings: () => handlers.onOpenSettings()
        })
      )
    )
  }

  openFolder(dir: string): void {
    void shell.openPath(dir)
  }
}
