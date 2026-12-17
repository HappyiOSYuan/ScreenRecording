import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { app, BrowserWindow, globalShortcut, ipcMain, Menu, nativeImage, screen } from 'electron'
import { APP_NAME } from '@shared/app'
import { IPC, type AppInfo, type RecorderStateInfo } from '@shared/ipc'
import { log } from './logger'
import { registerExportIpc } from './export/ipc'
import { allowMediaRoot, registerMediaProtocol, registerMediaScheme } from './media/protocol'
import { resolveRecorderBinary, resolveRecordingsRoot } from './paths'
import { ProjectStore } from './project/ProjectStore'
import { registerProjectIpc } from './project/ipc'
import { recorderBinaryPath } from './recorder/binaryPath'
import { registerRecorderIpc } from './recorder/ipc'
import { RecorderService } from './recorder/RecorderService'
import { Windows } from './windows'

const HUD_SHORTCUT = 'CommandOrControl+Shift+2'

// 自定义协议必须在 app ready 之前登记
registerMediaScheme()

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

registerExportIpc()

app.setName(APP_NAME)

void app.whenReady().then(async () => {
  if (process.platform === 'darwin' && !app.isPackaged) {
    const dockIcon = nativeImage.createFromPath(join(app.getAppPath(), 'resources', 'icon.png'))
    if (!dockIcon.isEmpty()) app.dock?.setIcon(dockIcon)
  }
  // Windows：去掉默认的「File / Edit」菜单栏（只在 win32；mac 保留系统菜单栏）
  if (process.platform === 'win32') Menu.setApplicationMenu(null)
  await registerMediaProtocol()

  const recordingsRoot = resolveRecordingsRoot(process.env, app.isPackaged, process.platform, app.getPath('videos'))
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

  const stopRecording = (): void => {
    flow.stop().catch((err: unknown) => log.error(`停止录制失败：${String(err)}`))
  }
  const handlers = {
    onToggleHud: () => windows.toggleHud(),
    onStartRecording: () => windows.triggerHudStart(),
    onStopRecording: stopRecording,
    onOpenFolder: () => windows.openFolder(recordingsRoot),
    onQuit: () => app.quit()
  }
  windows.createTray(handlers)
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
  recorderService?.killNow()
})
// 关闭所有窗口不退出：菜单栏常驻
app.on('window-all-closed', () => undefined)
