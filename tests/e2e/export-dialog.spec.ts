import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData, noGpu, NO_GPU_REASON } from './userData'

const PAGE = join(__dirname, '../../out/renderer/index.html')
const PRELOAD = join(__dirname, '../../out/preload/index.js')
// 以项目根目录启动（而不是直接指向 out/main/index.js）：app.getAppPath() 才是项目根，内置壁纸（resources/wallpapers）才能读到
const APP_ROOT = join(__dirname, '../..')
const FIXTURE = join(__dirname, '../fixtures/rec-synthetic')
// 截图放在 test-results 之外，避免被后续 playwright 运行清空
const RESULTS = join(__dirname, '../../test-artifacts/t6b')

let app: ElectronApplication
let tmp: string
let outDir: string
let counter = 0

type Win = { page: Page; id: number }
interface StoreLite {
  setBackground(bg: { type: string; value: string }): void
}
interface ApiLite {
  export: { open(p: string): Promise<number>; abort(id: number): Promise<void>; chooseOutput(n: string): Promise<string | null> }
}

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-exportdlg-'))
  outDir = join(tmp, 'out')
  mkdirSync(join(tmp, 'rec'), { recursive: true })
  mkdirSync(outDir, { recursive: true })
  mkdirSync(RESULTS, { recursive: true })
  app = await electron.launch({
    args: [APP_ROOT, ...isolatedUserData()],
    env: {
      ...process.env,
      ...isolatedLogEnv(),
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      // 输出目录也放进媒体根：壁纸用例要用 <video> 读回导出的文件
      SCREENRECORDING_MEDIA_ROOTS: `${join(tmp, 'rec')}${delimiter}${outDir}`,
      // 跳过保存对话框：输出到该目录下的 <录制文件夹名>.mp4
      SCREENRECORDING_EXPORT_DIR: outDir
    }
  })
  await app.firstWindow()
})

test.afterEach(async () => {
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents.getURL().includes('view=editor')) w.destroy()
    }
    delete process.env['SCREENRECORDING_EXPORT_FAIL']
  })
})

test.afterAll(async () => {
  await app?.close()
  rmSync(tmp, { recursive: true, force: true })
})

/** 新会话目录；返回目录和它对应的输出文件路径 */
function newSession(): { dir: string; out: string } {
  const name = `session-${++counter}`
  const dir = join(tmp, 'rec', name)
  cpSync(FIXTURE, dir, { recursive: true })
  return { dir, out: join(outDir, `${name}.mp4`) }
}

async function openEditor(dir: string, w = 1440, h = 900): Promise<Win> {
  const pagePromise = app.waitForEvent('window', { predicate: (p) => p.url().includes('view=editor') })
  const id = await app.evaluate(
    ({ BrowserWindow }, a) => {
      const win = new BrowserWindow({
        width: a.w,
        height: a.h,
        useContentSize: true,
        enableLargerThanScreen: true,
        x: 0,
        y: 0,
        minWidth: 1100,
        minHeight: 700,
        webPreferences: { preload: a.preload, contextIsolation: true, sandbox: true, nodeIntegration: false }
      })
      win.setIgnoreMouseEvents(true) // 不接收真实鼠标，Playwright 的合成事件不受影响
      win.focus()
      void win.loadURL(`file://${a.page}?view=editor&dir=${encodeURIComponent(a.dir)}`)
      return win.id
    },
    { w, h, preload: PRELOAD, page: PAGE, dir }
  )
  const page = await pagePromise
  page.on('pageerror', (e) => process.stderr.write(`[editor pageerror] ${e.message}\n`))
  await expect(page.locator('#preview-canvas')).toBeVisible({ timeout: 10000 })
  await expect(page.locator('#export-btn')).toBeEnabled({ timeout: 10000 })
  return { page, id }
}

async function setTheme(win: Win, theme: 'light' | 'dark'): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t
  }, theme)
  await win.page.emulateMedia({ colorScheme: theme })
  await win.page.waitForTimeout(250)
}

const store = <T>(page: Page, fn: (s: StoreLite) => T | Promise<T>): Promise<T> =>
  page.evaluate(
    ([src]) => {
      const s = (window as unknown as { __editorTest: { store: StoreLite } }).__editorTest.store
      return new Function('s', `return (${src})(s)`)(s)
    },
    [fn.toString()]
  ) as Promise<T>

const dialog = (page: Page) => page.getByTestId('export-dialog')
const phase = (page: Page) => dialog(page).getAttribute('data-phase')
const waitPhase = (page: Page, p: string, timeout = 45000) =>
  expect(dialog(page)).toHaveAttribute('data-phase', p, { timeout })

/** 等导出完成；中途失败就带着弹窗里的错误原因直接报错 */
async function waitDone(page: Page, timeout = 45000): Promise<void> {
  await expect
    .poll(
      async () => {
        const p = await phase(page)
        if (p === 'failed') throw new Error(`导出失败：${await page.getByTestId('export-error').textContent()}`)
        return p
      },
      { timeout }
    )
    .toBe('done')
}

async function openDialog(page: Page): Promise<void> {
  await page.locator('#export-btn').click()
  await expect(dialog(page)).toBeVisible()
  await expect(dialog(page)).toHaveAttribute('data-phase', 'choose')
  await page.waitForTimeout(300) // 等弹窗 200ms 进场动画结束再截图
}

test('导出（浅色）：13 选择规格 → 14 导出中 → 15 完成，文件存在；弹窗期间编辑器不可操作', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(90000)
  const { dir, out } = newSession()
  const win = await openEditor(dir)
  const page = win.page
  await openDialog(page)

  // 13：规格与尺寸、裁剪后时长
  await expect(page.getByTestId('export-preset-1080p')).toContainText('1728 × 1080')
  await expect(page.getByTestId('export-preset-source')).toContainText('2560 × 1600')
  await expect(page.getByTestId('export-preset-1080p')).toHaveAttribute('aria-checked', 'true')
  await expect(dialog(page)).toContainText('00:06.0')
  await page.screenshot({ path: join(RESULTS, 'export-13-choose-light.png') })

  await page.getByTestId('export-start').click()
  await waitPhase(page, 'running')
  // 弹窗外的编辑器整体 inert，Delete / 空格不会作用到编辑器
  await expect(page.locator('[inert]')).toHaveCount(1)
  await page.keyboard.press('Space')
  expect(await page.evaluate(() => (window as unknown as { __editorTest: { store: { playing: boolean } } }).__editorTest.store.playing)).toBe(false)
  // 14：百分比、帧数、已用时间（尽量截到中途）
  await expect(page.getByTestId('export-frames')).toContainText('帧')
  await page.waitForFunction(() => {
    const t = document.querySelector('[data-testid="export-percent"]')?.textContent ?? ''
    const n = parseInt(t, 10)
    return n >= 15 || !document.querySelector('[data-phase="running"]')
  }, undefined, { timeout: 30000 })
  if ((await phase(page)) === 'running') await page.screenshot({ path: join(RESULTS, 'export-14-running-light.png') })

  await waitDone(page)
  expect(existsSync(out)).toBe(true)
  expect(statSync(out).size).toBeGreaterThan(10_000)
  await expect(page.getByTestId('export-size')).toHaveText('1728 × 1080')
  await expect(dialog(page)).toContainText('导出完成')
  await expect(dialog(page)).toContainText(basename(out))
  await page.waitForTimeout(200)
  await page.screenshot({ path: join(RESULTS, 'export-15-done-light.png') })
  await page.getByTestId('export-finish').click()
  await expect(dialog(page)).toHaveCount(0)
})

test('导出（深色）：原始分辨率；写入失败（ENOSPC）→ 16 失败文案 + 无残留文件 → 重试成功', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(120000)
  const { dir, out } = newSession()
  const win = await openEditor(dir)
  const page = win.page
  await setTheme(win, 'dark')
  await openDialog(page)
  await page.getByTestId('export-preset-source').click()
  await expect(page.getByTestId('export-preset-source')).toHaveAttribute('aria-checked', 'true')
  await page.screenshot({ path: join(RESULTS, 'export-13-choose-dark.png') })

  await app.evaluate(() => {
    process.env['SCREENRECORDING_EXPORT_FAIL'] = 'enospc'
  })
  await page.getByTestId('export-start').click()
  await waitPhase(page, 'failed')
  await expect(page.getByTestId('export-error')).toHaveText('导出失败：磁盘空间不足')
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(RESULTS, 'export-16-failed-dark.png') })
  await expect.poll(() => existsSync(out), { timeout: 5000 }).toBe(false) // 半成品已删除

  // 重试：恢复正常写入 → 重新开始并完成
  await app.evaluate(() => {
    delete process.env['SCREENRECORDING_EXPORT_FAIL']
  })
  await page.getByTestId('export-retry').click()
  await waitPhase(page, 'running', 10000)
  await waitDone(page)
  expect(existsSync(out)).toBe(true)
  await expect(page.getByTestId('export-size')).toHaveText('2560 × 1600')
  await page.waitForTimeout(250)
  await page.screenshot({ path: join(RESULTS, 'export-15-done-dark.png') })
  await setTheme(win, 'light')
})

test('取消导出：回到选择规格，没有残留文件；导出中关闭窗口会被拦下并提示', async () => {
  test.setTimeout(90000)
  const { dir, out } = newSession()
  const win = await openEditor(dir)
  const page = win.page
  await openDialog(page)
  await page.getByTestId('export-start').click()
  await waitPhase(page, 'running')
  await page.waitForFunction(() => parseInt(document.querySelector('[data-testid="export-percent"]')?.textContent ?? '0', 10) >= 1, undefined, {
    timeout: 20000
  })

  // 关闭窗口：被拦下，弹窗里出现提示
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), win.id)
  await expect(page.getByTestId('export-close-notice')).toBeVisible({ timeout: 5000 })
  const alive = await app.evaluate(({ BrowserWindow }, id) => !!BrowserWindow.fromId(id) && !BrowserWindow.fromId(id)!.isDestroyed(), win.id)
  expect(alive).toBe(true)
  await page.screenshot({ path: join(RESULTS, 'export-14-close-notice.png') })

  await page.getByTestId('export-cancel').click()
  await waitPhase(page, 'choose', 15000)
  await expect.poll(() => existsSync(out), { timeout: 5000 }).toBe(false)
  // 取消后可以再次开始
  await expect(page.getByTestId('export-start')).toBeEnabled()
})

test('壁纸背景导出：成片背景不是黑底', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(90000)
  const { dir, out } = newSession()
  const win = await openEditor(dir)
  const page = win.page
  await store(page, (s) => s.setBackground({ type: 'wallpaper', value: 'wallpaper-1' }))
  await page.waitForTimeout(500)
  await openDialog(page)
  await page.getByTestId('export-start').click()
  await waitDone(page)
  expect(existsSync(out)).toBe(true)

  // 把导出的文件读回来，取画面左上角（留白区域 = 背景）
  const px = await page.evaluate(async (p) => {
    const v = document.createElement('video')
    v.crossOrigin = 'anonymous'
    v.muted = true
    v.src = `media://local/${encodeURIComponent(p)}`
    await new Promise<void>((resolve, reject) => {
      v.onloadeddata = () => resolve()
      v.onerror = () => reject(new Error('读不回导出文件'))
    })
    v.currentTime = 0.5
    await new Promise<void>((resolve) => {
      v.onseeked = () => resolve()
    })
    const c = document.createElement('canvas')
    c.width = v.videoWidth
    c.height = v.videoHeight
    const ctx = c.getContext('2d') as CanvasRenderingContext2D
    ctx.drawImage(v, 0, 0)
    const d = ctx.getImageData(12, 12, 1, 1).data
    return [d[0], d[1], d[2]]
  }, out)
  process.stdout.write(`wallpaper export corner pixel: ${px.join(',')}\n`)
  expect(px[0] + px[1] + px[2]).toBeGreaterThan(150)
})

test('export:open 只接受用户选定（chooseOutput 返回）的路径', async () => {
  const { dir } = newSession()
  const win = await openEditor(dir)
  const forbidden = join(tmp, `forbidden-${Date.now()}.mp4`) // 不在任何允许目录里，也没被 chooseOutput 选过
  const r = await win.page.evaluate(async (p) => {
    const api = (window as unknown as { api: ApiLite }).api
    try {
      await api.export.open(p)
      return 'opened'
    } catch (err) {
      return err instanceof Error ? err.message : String(err)
    }
  }, forbidden)
  expect(r).toContain('不是用户选定的位置')
  expect(existsSync(forbidden)).toBe(false)

  // chooseOutput 返回的路径可以打开
  const ok = await win.page.evaluate(async () => {
    const api = (window as unknown as { api: ApiLite }).api
    const path = await api.export.chooseOutput('approved-check.mp4')
    if (!path) return 'no path'
    const id = await api.export.open(path)
    await api.export.abort(id)
    return 'ok'
  })
  expect(ok).toBe('ok')
  expect(existsSync(join(outDir, 'approved-check.mp4'))).toBe(false) // abort 已删除
  // 选过之后，其它路径依然被拒绝
  const again = await win.page.evaluate(async (p) => {
    const api = (window as unknown as { api: ApiLite }).api
    try {
      await api.export.open(p)
      return 'opened'
    } catch {
      return 'rejected'
    }
  }, forbidden)
  expect(again).toBe('rejected')
})
