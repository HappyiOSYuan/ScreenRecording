import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen } from 'electron'
import { APP_ID, APP_NAME } from '@shared/app'
import type { UpdateBusy } from '@shared/appWindows'
import { dialogView, menuVersion } from '@shared/updateUi'
import { IPC, type AppInfo, type RecorderStateInfo } from '@shared/ipc'
import { AppWindows } from './appWindows'
import { log } from './logger'
import { isWritingExport, registerExportIpc } from './export/ipc'
import { initLang } from './lang'
import { allowMediaRoot, registerMediaProtocol, registerMediaScheme } from './media/protocol'
import { initNotifier } from './notify/ipc'
import type { Notifier } from './notify/Notifier'
import { resolveRecorderBinary, resolveRecordingsRoot } from './paths'
import { ProjectStore } from './project/ProjectStore'
import { registerProjectIpc } from './project/ipc'
import { recorderBinaryPath } from './recorder/binaryPath'
import { registerRecorderIpc } from './recorder/ipc'
import { RecorderService } from './recorder/RecorderService'
import { initUpdater } from './update/ipc'
import type { Updater } from './update/Updater'
import { Windows } from './windows'

const HUD_SHORTCUT = 'CommandOrControl+Shift+2'

// 自定义协议必须在 app ready 之前登记
registerMediaScheme()

/** 手动检查并等出结果；已经在下载或下载好了就不用查。 */
async function checkFromMenu(updates: Updater): Promise<void> {
  await updates.check(false)
  // 定时检查正在进行时 check() 直接返回：等它结束
  while (updates.snapshot().state.kind === 'checking') await new Promise((r) => setTimeout(r, 200))
}

/** 开发/测试用的隐藏窗口：承载 harness 测试页（?harness=compositor|export）。打包版没有。 */
function createHarnessWindow(): void {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1100,
    minHeight: 700,
    title: APP_NAME,
    show: false,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  // 页面 <title> 会覆盖窗口标题，这里保持为 APP_NAME
  win.on('page-title-updated', (e) => e.preventDefault())

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
}

ipcMain.handle(
  IPC.getAppInfo,
  (): AppInfo => ({
    name: APP_NAME,
    version: app.getVersion(),
    electron: process.versions.electron
  })
)

ipcMain.on(IPC.logBadCursorImages, (_e, ids: unknown) => {
  if (!Array.isArray(ids)) return
  const list = ids.filter((id) => Number.isInteger(id)).slice(0, 64)
  log.warn(`cursor images failed to decode, drawing arrow instead: ${list.join(', ')}`)
})

let notifier: Notifier | null = null
let updater: Updater | null = null
registerExportIpc(() => notifier)

app.setName(APP_NAME)
// Windows 通知要求进程的 AppUserModelId 与安装包一致
if (process.platform === 'win32') app.setAppUserModelId(APP_ID)

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !app.isPackaged) {
    const dockIcon = nativeImage.createFromPath(join(app.getAppPath(), 'resources', 'icon.png'))
    if (!dockIcon.isEmpty()) app.dock?.setIcon(dockIcon)
  }
  // Windows：去掉默认的「File / Edit」菜单栏（只在 win32；mac 保留系统菜单栏）
  if (process.platform === 'win32') Menu.setApplicationMenu(null)
  const recordingsRoot = resolveRecordingsRoot(process.env, app.isPackaged, process.platform, app.getPath('videos'))
  // 必须在建录制目录之前：目录是否已存在用来判断是不是从只有中文的旧版升级
  initLang(existsSync(recordingsRoot))
  await registerMediaProtocol()

  mkdirSync(recordingsRoot, { recursive: true })
  // media:// 默认只放行 ~/Movies/ScreenRecording；Windows 的录制目录在「视频」文件夹里，要显式放行
  if (process.platform === 'win32') await allowMediaRoot(recordingsRoot)
  const store = new ProjectStore(recordingsRoot)
  const service = new RecorderService({
    binaryPath: resolveRecorderBinary(recorderBinaryPath(), process.env, app.isPackaged),
    recordingsRoot,
    ownPid: process.pid,
    log,
    // 读取列表失败时的降级：macOS 上 Electron 的 display.id 就是 CGDirectDisplayID
    fallbackDisplays: () =>
      screen.getAllDisplays().map((d) => ({
        id: d.id,
        main: d.id === screen.getPrimaryDisplay().id,
        width: d.size.width,
        height: d.size.height,
        pixelWidth: Math.round(d.size.width * d.scaleFactor),
        pixelHeight: Math.round(d.size.height * d.scaleFactor),
        scale: d.scaleFactor
      }))
  })
  recorderService = service
  const windows = new Windows({
    allowDir: async (dir) => {
      await allowMediaRoot(dir)
      await store.allow(dir)
    },
    hudTestColor: process.env['SCREENRECORDING_HUD_TEST_COLOR'] ?? null,
    recordingsRoot
  })
  const thumbDir = join(app.getPath('temp'), `${APP_NAME}-thumbs`)
  mkdirSync(thumbDir, { recursive: true })
  const flow = registerRecorderIpc(service, windows, thumbDir)
  registerProjectIpc(store)

  const notify = initNotifier({
    showHud: () => windows.showHud(true),
    openUpdate: () => appWindows.openUpdate()
  })
  notifier = notify
  service.on('interrupted', (saved: boolean) => notify.recordingInterrupted(saved))
  const busy = (): UpdateBusy => (flow.isBusy() ? 'recording' : windows.isExporting() || isWritingExport() ? 'exporting' : null)
  let newVersion: string | null = null
  const updates = initUpdater({
    busy,
    announce: (version, stage) => notify.newVersion(version, stage),
    changed: (snapshot) => {
      newVersion = menuVersion(snapshot.state, newVersion)
      windows.setNewVersion(newVersion)
    }
  })
  updater = updates
  const appWindows = new AppWindows({
    load: (win, view) => windows.loadView(win, view),
    hasUpdateDialog: () => {
      const view = dialogView(updates.snapshot().state)
      return view !== null && view !== 'keep'
    },
    quitPending: () => windows.quitNeedsPrompt(),
    busy
  })
  windows.onQuitCancelled(() => updates.cancelInstall())

  const stopRecording = (): void => {
    flow.stop().catch((err: unknown) => log.error(`停止录制失败：${String(err)}`))
  }
  const handlers = {
    onToggleHud: () => windows.toggleHud(),
    onStartRecording: () => windows.triggerHudStart(),
    onStopRecording: stopRecording,
    onOpenFolder: () => windows.openFolder(recordingsRoot),
    onQuit: () => app.quit(),
    onOpenSettings: () => appWindows.openSettings(),
    onOpenUpdate: () => appWindows.openUpdate(),
    // 菜单里的「检查更新…」：查到新版本开更新小窗，已是最新或失败开设置窗口看结果
    onCheckUpdates: () => {
      checkFromMenu(updates)
        .then(() => appWindows.openUpdate())
        .catch((err: unknown) => log.error(`检查更新失败：${String(err)}`))
    }
  }
  windows.createTray(handlers)
  windows.createAppMenu()
  windows.createDockMenu(handlers)

  // 备用入口：⌘⇧2 显示/隐藏控制条；录制中按下 = 停止录制。被占用时只写日志
  const registered = globalShortcut.register(HUD_SHORTCUT, () => {
    if (windows.cancelCountdownIfActive()) return // 倒计时期间 ⌘⇧2 = 取消倒计时
    const state = service.state
    if (state === 'recording') stopRecording()
    else if (state === 'starting' || state === 'stopping') return
    else windows.toggleHud()
  })
  if (!registered) log.warn(`全局快捷键 ${HUD_SHORTCUT} 注册失败（可能被其他应用占用）`)
  service.on('state', (info: RecorderStateInfo) => windows.updateTray(info))
  // 退出：编辑器逐个询问，处理完自动继续退出
  app.on('before-quit', () => windows.setQuitting(true))

  // Dock 图标常驻：菜单栏图标可能被挤掉，Dock 是备用入口
  if (!app.isPackaged) createHarnessWindow()
  windows.showHud()

  // 开发版测试用：e2e 经它注入更新状态、读菜单内容、模拟点击
  if (!app.isPackaged) Object.assign(globalThis, { __testApp: { updater: updates, windows, appWindows, handlers, notifier: notify } })

  log.info(`ready: ${APP_NAME} ${app.getVersion()} electron ${process.versions.electron}`)
  app.on('activate', () => windows.showHud(true))
}).catch((err: unknown) => {
  // 启动流程任何一步抛错都会导致没有窗口：必须留下日志
  log.error(`启动失败：${err instanceof Error ? (err.stack ?? err.message) : String(err)}`)
})

// 退出前结束还在运行的录制程序子进程（list / record），不留孤儿进程。同步完成，不拖慢退出
let recorderService: RecorderService | null = null
app.on('will-quit', () => {
  globalShortcut.unregisterAll()
  // 先判断装不装（录制中不装），结束录制子进程之后再启动替换
  const install = updater?.willQuit()
  recorderService?.killNow()
  install?.()
})
// 关闭所有窗口不退出：菜单栏常驻
app.on('window-all-closed', () => undefined)
