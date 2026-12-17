import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData } from './userData'

// 以项目根目录启动（等同 electron .）：app.getAppPath() 才是项目根，录制程序的默认路径才对
const MAIN = join(__dirname, '../..')
const FAKE = join(__dirname, '../fixtures/fake-recorder.mjs')
const REAL = join(__dirname, '../../resources/bin/sck-recorder')
const HUD_COLOR = '#ff00ff'

let tmp: string
let app: ElectronApplication | null = null

test.beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-flow-'))
})

test.afterEach(async () => {
  await app?.close().catch(() => undefined)
  app = null
  rmSync(tmp, { recursive: true, force: true })
})

async function launch(env: Record<string, string>): Promise<void> {
  app = await electron.launch({
    args: [MAIN, ...isolatedUserData()],
    env: {
      ...process.env,
      ...isolatedLogEnv(),
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      ...env
    }
  })
}

/** 按 URL 里的 view 参数找窗口；还没出现就等。 */
async function viewPage(view: string, timeout = 20000): Promise<Page> {
  const a = app as ElectronApplication
  const match = (p: Page): boolean => p.url().includes(`view=${view}`)
  // 轮询窗口列表，不依赖「window」事件：窗口可能在调用前就已创建，但页面还没加载完 URL（事件已发过，等事件会白等）
  const deadline = Date.now() + timeout
  for (;;) {
    const found = a.windows().find(match)
    if (found) return found
    if (Date.now() > deadline) throw new Error(`等不到 view=${view} 的窗口（${timeout}ms）`)
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function sessionDirs(): Promise<string[]> {
  const root = join(tmp, 'rec')
  if (!existsSync(root)) return []
  return readdirSync(root).map((n) => join(root, n))
}

async function hudVisible(): Promise<boolean> {
  return (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
    return !!w && w.isVisible()
  })
}

/** 点录制并等到进入 recording（含 3 秒倒计时）。 */
async function recordAndWait(hud: Page): Promise<void> {
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  await expect(hud.locator('#state')).toHaveText('recording', {
    timeout: 20000
  })
}

test('假录制程序：HUD → 录制 → 停止 → 编辑器打开并生成 project.json', async () => {
  test.setTimeout(60000)
  await launch({
    SCREENRECORDING_RECORDER_BIN: FAKE,
    FAKE_RECORDER_MODE: 'normal'
  })
  const hud = await viewPage('hud')
  expect(await hudVisible()).toBe(true)

  // 录制前：长条右边缘的屏幕 x（窗口坐标 + 页面内矩形）
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400) // 等长条进场动画
  const barRightOf = async (): Promise<number> => {
    const r = await hud.locator('#hud-card').evaluate((el) => el.getBoundingClientRect().right)
    const b = await (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
      return w?.getBounds().x ?? 0
    })
    return b + r
  }
  const rightBefore = await barRightOf()
  await recordAndWait(hud)
  await expect(hud.locator('#stop-btn')).toBeVisible()
  await expect(hud.locator('#timer')).not.toHaveText('00:00', {
    timeout: 5000
  })
  // 录制中长条可见：窗口显示、右边缘与录制前一致（「停止」原地不动）、底边距 workArea 底 24、整体在工作区内
  await expect
    .poll(async () => {
      const r = await (app as ElectronApplication).evaluate(({ BrowserWindow, screen }) => {
        const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
        return {
          visible: !!w && w.isVisible(),
          b: w?.getBounds() ?? null,
          wa: screen.getDisplayMatching(w?.getBounds() as Electron.Rectangle).workArea
        }
      })
      if (!r.visible || !r.b) return false
      return (
        Math.abs(r.wa.y + r.wa.height - (r.b.y + r.b.height - 24) - 24) <= 2 &&
        r.b.y >= r.wa.y &&
        r.b.x >= r.wa.x &&
        r.b.x + r.b.width <= r.wa.x + r.wa.width &&
        r.b.y + r.b.height <= r.wa.y + r.wa.height
      )
    })
    .toBe(true)
  expect(Math.abs((await barRightOf()) - rightBefore)).toBeLessThanOrEqual(1)

  const editorPromise = viewPage('editor')
  await hud.locator('#stop-btn').click()
  const editor = await editorPromise

  await expect(editor.locator('#preview-canvas')).toBeVisible({
    timeout: 20000
  })
  await expect(editor.locator('.doc-meta')).toHaveText('2560×1600')
  const samples = await editor.evaluate(
    () =>
      (
        window as unknown as {
          __editorTest: { store: { telemetry: { samples: unknown[] } } }
        }
      ).__editorTest.store.telemetry.samples.length
  )
  expect(samples).toBeGreaterThan(0)
  const dirs = await sessionDirs()
  expect(dirs).toHaveLength(1)
  expect(dirs[0]).toMatch(/\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/)
  await expect(editor.locator('.doc-title')).toHaveText(basename(dirs[0]))
  const project = JSON.parse(readFileSync(join(dirs[0], 'project.json'), 'utf8')) as { version: number; zooms: unknown[] }
  expect(project.version).toBe(1)
  const zoomCount = await editor.evaluate(
    () =>
      (
        window as unknown as {
          __editorTest: { store: { project: { zooms: unknown[] } } }
        }
      ).__editorTest.store.project.zooms.length
  )
  expect(zoomCount).toBe(project.zooms.length)
  expect(existsSync(join(dirs[0], 'project.json.tmp'))).toBe(false)
  // 停止后 HUD 隐藏
  await expect.poll(hudVisible).toBe(false)
})

test('键盘：焦点在长条上按 Enter 开始录制；录制中 Esc 不收起，空格在「停止」上停止录制', async () => {
  test.setTimeout(60000)
  await launch({
    SCREENRECORDING_RECORDER_BIN: FAKE,
    FAKE_RECORDER_MODE: 'normal'
  })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#hud-card').click({ position: { x: 3, y: 26 } }) // 点长条空白处，焦点落在长条上
  await hud.keyboard.press('Enter')
  await expect(hud.locator('#state')).toHaveText('recording', {
    timeout: 20000
  })
  // 录制中 Esc 不响应
  await hud.keyboard.press('Escape')
  await expect(hud.locator('#stop-btn')).toBeVisible()
  expect(await hudVisible()).toBe(true)
  await hud.locator('#stop-btn').focus()
  await hud.keyboard.press('Space')
  await viewPage('editor')
})

const hasEditor = (): boolean => (app as ElectronApplication).windows().some((p) => p.url().includes('view=editor'))

test('录制刚开始就被系统中断（0.3 秒）：不打开编辑器，出错卡「没能开始」，会话目录被删除，可重试', async () => {
  test.setTimeout(60000)
  await launch({
    SCREENRECORDING_RECORDER_BIN: FAKE,
    FAKE_RECORDER_MODE: 'error-stop',
    FAKE_RECORDER_ERROR_AFTER_MS: '300'
  })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  await expect(hud.locator('#error-message')).toHaveText('录制没能开始：系统中断了录制', { timeout: 20000 })
  await hud.waitForTimeout(800)
  expect(hasEditor()).toBe(false)
  expect(await sessionDirs()).toHaveLength(0)
  expect(await hudVisible()).toBe(true)
  await expect(hud.locator('#error-open-saved')).toHaveCount(0)
  // 重试：回到录制前的控制条
  await hud.locator('#error-retry').click()
  await expect(hud.locator('#record-btn')).toBeVisible()
})

test('录制 2 秒后被系统中断：出错卡「打开已保存内容」，点击后编辑器打开', async () => {
  test.setTimeout(60000)
  await launch({
    SCREENRECORDING_RECORDER_BIN: FAKE,
    FAKE_RECORDER_MODE: 'error-stop',
    FAKE_RECORDER_ERROR_AFTER_MS: '2000'
  })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  await expect(hud.locator('#error-message')).toHaveText('录制中断：系统中断了录制，已保存之前的内容', { timeout: 20000 })
  await hud.waitForTimeout(500)
  expect(hasEditor()).toBe(false)
  expect(await sessionDirs()).toHaveLength(1)
  await expect(hud.locator('#error-close')).toBeVisible()
  const editorPromise = viewPage('editor')
  await hud.locator('#error-open-saved').click()
  const editor = await editorPromise
  await expect(editor.locator('#preview-canvas')).toBeVisible({
    timeout: 20000
  })
})

for (const after of ['granted', 'denied'] as const) {
  test(`麦克风未决定：先请求授权再录制（授权结果 ${after}）`, async () => {
    test.setTimeout(60000)
    const calls = join(tmp, 'calls.jsonl')
    await launch({
      SCREENRECORDING_RECORDER_BIN: FAKE,
      FAKE_RECORDER_MODE: 'normal',
      FAKE_RECORDER_MIC: 'notDetermined',
      FAKE_RECORDER_MIC_AFTER_REQUEST: after,
      FAKE_RECORDER_STATE_FILE: join(tmp, 'mic-requested'),
      FAKE_RECORDER_CALLS_FILE: calls
    })
    const hud = await viewPage('hud')
    await recordAndWait(hud)
    const lines = readFileSync(calls, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as string[])
    const reqIdx = lines.findIndex((c) => c[0] === 'permissions' && c.includes('--request') && c.includes('microphone'))
    const recIdx = lines.findIndex((c) => c[0] === 'record')
    expect(reqIdx).toBeGreaterThanOrEqual(0)
    expect(recIdx).toBeGreaterThan(reqIdx)
    expect(lines[recIdx].includes('--mic')).toBe(after === 'granted')
    // 停止后回到控制条：被拒时显示一行提示
    const editorPromise = viewPage('editor')
    await hud.locator('#stop-btn').click()
    await editorPromise
    await (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()
        .find((x) => x.webContents.getURL().includes('view=hud'))
        ?.showInactive()
    })
    if (after === 'denied') await expect(hud.locator('#mic-note')).toHaveText('麦克风未授权，本次录制不含麦克风')
    else await expect(hud.locator('#mic-note')).toHaveCount(0)
  })
}

test('控制条显示后别的窗口获得焦点：控制条仍可见', async () => {
  test.setTimeout(40000)
  await launch({
    SCREENRECORDING_RECORDER_BIN: FAKE,
    FAKE_RECORDER_MODE: 'normal'
  })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    const hudWin = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
    hudWin?.show()
    hudWin?.focus()
    const other = new BrowserWindow({ width: 300, height: 200, show: true })
    other.focus()
  })
  await hud.waitForTimeout(800)
  expect(await hudVisible()).toBe(true)
})

test('屏幕录制权限未开：打开权限窗口，不开始录制', async () => {
  test.skip(process.platform === 'win32', 'Windows 没有屏幕录制权限：录制不会被权限拦下')
  test.setTimeout(30000)
  await launch({
    SCREENRECORDING_RECORDER_BIN: FAKE,
    FAKE_RECORDER_MODE: 'no-screen'
  })
  const hud = await viewPage('hud')
  // aria-disabled（权限未开）会让 Playwright 认为按钮禁用：改看 disabled 属性
  await expect.poll(() => hud.locator('#record-btn').evaluate((el) => (el as HTMLButtonElement).disabled), { timeout: 20000 }).toBe(false)
  const permsPromise = viewPage('permissions')
  await hud.locator('#record-btn').click({ force: true }) // aria-disabled 在 Playwright 里算禁用
  const perms = await permsPromise
  await expect(perms.locator('#perm-screen')).toHaveAttribute('data-granted', 'false')
  await expect(perms.locator('#perm-microphone')).toHaveAttribute('data-granted', 'true')
  await expect(hud.locator('#state')).toHaveText('idle')
  expect(await sessionDirs()).toHaveLength(0)
})

test('真实录制：录主显示器约 3 秒，HUD 不在画面里', async () => {
  test.setTimeout(90000)
  test.skip(process.platform === 'win32', '依赖 mac 的 sck-recorder 与屏幕录制权限；Windows 真实录制由 W1/W3 在真机验证')
  test.skip(!existsSync(REAL), '没有 resources/bin/sck-recorder（先 npm run build:recorder）')
  await launch({ SCREENRECORDING_HUD_TEST_COLOR: HUD_COLOR })
  const hud = await viewPage('hud')
  const perms = await hud.evaluate(() =>
    (
      window as unknown as {
        api: { recorder: { permissions(): Promise<{ screen: boolean }> } }
      }
    ).api.recorder.permissions()
  )
  test.skip(!perms.screen, '当前环境没有屏幕录制权限')
  expect(await hudVisible()).toBe(true)

  await recordAndWait(hud)
  await hud.waitForTimeout(3000)
  // 录制中的胶囊窗口位置（停止后窗口会回到卡片形态，所以要在这里取）
  expect(await hudVisible()).toBe(true)
  const bounds = await (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
    return w ? w.getBounds() : null
  })
  const editorPromise = viewPage('editor')
  await hud.locator('#stop-btn').click()
  const editor = await editorPromise
  await expect(editor.locator('#preview-canvas')).toBeVisible({
    timeout: 20000
  })

  const dirs = await sessionDirs()
  expect(dirs).toHaveLength(1)
  const dir = dirs[0]
  const screen = join(dir, 'screen.mp4')
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as {
    scale: number
    sizePixels: { w: number; h: number }
    excludedApp: boolean
  }
  expect(meta.excludedApp).toBe(true)
  expect(readFileSync(join(dir, 'cursor.jsonl'), 'utf8').trim().length).toBeGreaterThan(0)

  // screen.mp4 可读，时长约 3 秒
  const duration = Number(
    execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', screen]).toString().trim()
  )
  expect(duration).toBeGreaterThan(2.5)
  expect(duration).toBeLessThan(5)

  // HUD 所在矩形（窗口点坐标 × 缩放 = 画面像素）不应出现 HUD 的纯色背景
  expect(bounds).not.toBeNull()
  const rect = {
    x: Math.round((bounds?.x ?? 0) * meta.scale),
    y: Math.round((bounds?.y ?? 0) * meta.scale),
    w: Math.round((bounds?.width ?? 0) * meta.scale),
    h: Math.round((bounds?.height ?? 0) * meta.scale)
  }
  const frame = (file: string, filter: string, t: number): Buffer =>
    execFileSync(
      'ffmpeg',
      ['-v', 'error', '-ss', String(t), '-i', file, '-frames:v', '1', '-vf', filter, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'],
      { maxBuffer: 1 << 28 }
    )
  const magentaRatio = (buf: Buffer): number => {
    let n = 0
    for (let i = 0; i + 2 < buf.length; i += 3) {
      if (buf[i] > 200 && buf[i + 1] < 60 && buf[i + 2] > 200) n++
    }
    return n / (buf.length / 3)
  }
  const crop = `crop=${rect.w}:${rect.h}:${rect.x}:${rect.y}`
  const probe = frame(screen, crop, 1.5)
  expect(probe.length).toBe(rect.w * rect.h * 3) // 取到了完整的一帧，不是空数据
  expect(magentaRatio(probe)).toBeLessThan(0.005)
  expect(magentaRatio(frame(screen, crop, 0.5))).toBeLessThan(0.005)

  // 对照：停止后 HUD 已隐藏，让它重新显示，再不排除自己直接录 2 秒：
  // HUD 必须能在画面里检测到，否则上面的「没有 HUD」可能只是检测方法无效。
  await (app as ElectronApplication).evaluate(({ BrowserWindow }, b) => {
    for (const x of BrowserWindow.getAllWindows()) if (x.webContents.getURL().includes('view=editor')) x.hide() // 编辑器会盖住控制条
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
    if (b) w?.setBounds(b)
    w?.showInactive()
  }, bounds)
  await hud.waitForTimeout(500)
  const control = join(tmp, 'control')
  await (app as ElectronApplication).evaluate(
    async (_e, args: { bin: string; out: string }) => {
      const { spawn } = process.mainModule?.require('node:child_process') as typeof import('node:child_process')
      await new Promise<void>((resolve) => {
        const c = spawn(args.bin, ['record', '--out', args.out, '--duration', '2'], { stdio: ['pipe', 'ignore', 'ignore'] }) // stdin 保持打开：EOF 会让录制程序停止
        c.on('close', () => resolve())
        c.on('error', () => resolve())
      })
    },
    { bin: REAL, out: control }
  )
  expect(existsSync(join(control, 'screen.mp4'))).toBe(true)
  // 窗口回到卡片形态后，卡片本体是白色，只有窗口底色（品红）露在卡片周围：占比不高，但远高于检测阈值
  expect(magentaRatio(frame(join(control, 'screen.mp4'), crop, 1))).toBeGreaterThan(0.1)
})

test('真实录制：App 在前台开始录制后切到 TextEdit 打字，插入点采样齐全', async () => {
  test.setTimeout(120000)
  test.skip(process.platform !== 'darwin', '依赖 mac 的 TextEdit、osascript 与 sck-recorder')
  test.skip(!existsSync(REAL), '没有 resources/bin/sck-recorder（先 npm run build:recorder）')
  test.skip(!existsSync('/System/Applications/TextEdit.app'), '机器上没有 TextEdit')
  await launch({})
  const hud = await viewPage('hud')
  const perms = await hud.evaluate(() =>
    (
      window as unknown as {
        api: { recorder: { permissions(): Promise<{ screen: boolean }> } }
      }
    ).api.recorder.permissions()
  )
  test.skip(!perms.screen, '当前环境没有屏幕录制权限')
  const osa = (...lines: string[]): string =>
    execFileSync(
      'osascript',
      lines.flatMap((l) => ['-e', l]),
      { timeout: 30000 }
    ).toString()
  let docName = ''
  try {
    // 只在自己新建的文档里打字，不保存；记下文档名，结束时只关这一个
    docName = osa('tell application "TextEdit"', 'set d to make new document', 'return name of d', 'end tell').trim()
  } catch {
    test.skip(true, '没有辅助功能/自动化权限，无法驱动 TextEdit')
  }
  try {
    // 此刻前台是我们的 App：先点开始，再切到 TextEdit（用户的真实路径）
    await recordAndWait(hud)
    osa(
      'tell application "TextEdit" to activate',
      'delay 0.5',
      'tell application "System Events"',
      'repeat 20 times',
      'keystroke "w"',
      'delay 0.08',
      'end repeat',
      'end tell'
    )
    const editorPromise = viewPage('editor')
    await hud.locator('#stop-btn').click()
    await editorPromise
    const dirs = await sessionDirs()
    expect(dirs).toHaveLength(1)
    const meta = JSON.parse(readFileSync(join(dirs[0], 'meta.json'), 'utf8')) as { keyEvents: number; caretSamples: number }
    expect(meta.keyEvents).toBeGreaterThanOrEqual(18)
    expect(meta.caretSamples).toBeGreaterThanOrEqual(18)
  } finally {
    closeOwnDoc(osa, docName)
  }
})

/** 只按名字关闭测试自己新建的 TextEdit 文档（不保存）；若它已被自动存到 iCloud，再把这一个文件移到废纸篓 */
function closeOwnDoc(osa: (...lines: string[]) => string, name: string): void {
  if (!name || !/^Untitled/.test(name)) return
  const q = name.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  try {
    const path = osa(
      'tell application "TextEdit"',
      `if exists (document named "${q}") then`,
      `set d to document named "${q}"`,
      'set p to ""',
      'try',
      'set p to (path of d) as text',
      'end try',
      'close d saving no',
      'return p',
      'end if',
      'return ""',
      'end tell'
    ).trim()
    const iCloud = join(homedir(), 'Library/Mobile Documents/com~apple~TextEdit/Documents/')
    if (path.startsWith(iCloud) && existsSync(path)) {
      osa('tell application "Finder" to delete (POSIX file "' + path.replace(/"/g, '\\"') + '" as alias)')
    }
  } catch {
    // 清理失败不影响用例结果
  }
}
