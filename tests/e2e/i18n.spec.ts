// 英文界面：控制条（横排、竖排）、编辑器、导出对话框、权限窗口没有中文、文字不被截断或溢出；运行中切换语言立即生效。
// 截图在 test-artifacts/c1-i18n/。
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData, noGpu, NO_GPU_REASON } from './userData'

const ROOT = join(__dirname, '../..')
const FAKE = join(__dirname, '../fixtures/fake-recorder.mjs')
const FIXTURE = join(__dirname, '../fixtures/rec-synthetic')
const ART = join(ROOT, 'test-artifacts/c1-i18n')

let tmp: string
let app: ElectronApplication | null = null

test.beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-i18n-'))
  mkdirSync(ART, { recursive: true })
})
test.afterEach(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy())).catch(() => undefined)
  await app?.close().catch(() => undefined)
  app = null
  rmSync(tmp, { recursive: true, force: true })
})

async function launch(lang: 'zh' | 'en' | null, env: Record<string, string> = {}): Promise<void> {
  app = await electron.launch({
    args: [ROOT, ...isolatedUserData(lang)],
    env: {
      ...process.env,
      ...isolatedLogEnv(),
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      SCREENRECORDING_RECORDER_BIN: FAKE,
      SCREENRECORDING_MEDIA_ROOTS: tmp,
      SCREENRECORDING_EXPORT_DIR: join(tmp, 'out'),
      ...env
    }
  })
  await viewPage('hud')
}

async function viewPage(view: string): Promise<Page> {
  const find = (): Page | undefined => (app as ElectronApplication).windows().find((p) => p.url().includes(`view=${view}`))
  await expect.poll(() => !!find(), { timeout: 20000 }).toBe(true)
  return find() as Page
}

/** 页面上可见的文字和读屏属性里没有中文；文字在视口、按钮和会裁切的祖先之内，按钮文字不折行。 */
async function expectEnglishAndFits(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(450) // 等进场动画
  await page.screenshot({ path: join(ART, `${name}.png`) })
  const problems = await page.evaluate(() => {
    const han = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
    const out: string[] = []
    // 用户数据允许省略号：录制名、输出文件名、所选窗口的 App 名、麦克风设备名
    const userData = '.ellipsis, .mode-label, #mic-name'
    const visible = (el: Element): boolean => {
      for (let e: Element | null = el; e; e = e.parentElement) {
        const s = getComputedStyle(e)
        if (s.display === 'none' || s.visibility === 'hidden' || s.opacity === '0' || e.classList.contains('sr-only')) return false
      }
      return true
    }
    if (han.test(document.title)) out.push(`document.title: ${document.title}`)
    for (const el of document.body.querySelectorAll('*')) {
      for (const a of ['aria-label', 'title', 'placeholder', 'aria-valuetext', 'alt']) {
        const v = el.getAttribute(a)
        if (v && han.test(v)) out.push(`${a}: ${v}`)
      }
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent?.trim() ?? ''
      const parent = n.parentElement
      if (!text || !parent) continue
      if (han.test(text)) out.push(`text: ${text}`)
      if (!visible(parent) || parent.closest(userData)) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      const r = range.getBoundingClientRect()
      if (r.width === 0) continue
      const outside = (b: { left: number; right: number; top: number; bottom: number }): boolean =>
        r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 2 || r.bottom > b.bottom + 2
      if (outside({ left: 0, top: 0, right: innerWidth, bottom: innerHeight })) out.push(`outside window: ${text}`)
      for (let e: Element | null = parent; e && e !== document.body; e = e.parentElement) {
        const s = getComputedStyle(e)
        const control = e.matches('button, [role="radio"], [role="option"]')
        if ((control || s.overflowX !== 'visible' || s.overflowY !== 'visible') && outside(e.getBoundingClientRect()))
          out.push(`clipped by ${e.tagName}.${e.className}: ${text}`)
      }
      if (parent.closest('button') && range.getClientRects().length > 1) out.push(`wrapped in button: ${text}`)
    }
    for (const b of document.querySelectorAll<HTMLElement>('button, [role="radiogroup"]')) {
      if (visible(b) && b.clientWidth > 0 && !b.querySelector(userData) && b.scrollWidth > b.clientWidth + 1)
        out.push(`overflow: ${b.textContent?.trim()} ${b.scrollWidth}>${b.clientWidth}`)
    }
    return out
  })
  expect(problems, name).toEqual([])
}

/** 设备名是系统给的数据：换成英文名，免得和界面文字混在一起 */
async function stubPermissions(microphone = 'granted', screen = true, micName = 'Test Microphone'): Promise<void> {
  await (app as ElectronApplication).evaluate(({ ipcMain }, o) => {
    ipcMain.removeHandler('recorder:permissions')
    ipcMain.handle('recorder:permissions', () => ({ screen: o.screen, accessibility: true, microphone: o.microphone, micName: o.micName }))
  }, { microphone, screen, micName })
}

async function pushState(state: Record<string, unknown>): Promise<void> {
  await (app as ElectronApplication).evaluate(({ BrowserWindow }, s) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('recorder:state', s)
  }, state)
}

const setLang = (page: Page, lang: 'zh' | 'en'): Promise<unknown> =>
  page.evaluate((l) => (window as unknown as { api: { lang: { set(v: string): Promise<unknown> } } }).api.lang.set(l), lang)

async function dragHudTo(hud: Page, where: 'left' | 'right'): Promise<void> {
  const wa = await (app as ElectronApplication).evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
  const x = where === 'left' ? wa.x + 10 : wa.x + wa.width - 10
  await hud.evaluate(
    async (p) => {
      const api = (window as unknown as { api: { hud: { dragStart(): void; dragMove(a: number, b: number, c: number, d: number): void; dragEnd(): Promise<unknown> } } }).api.hud
      api.dragStart()
      api.dragMove(0, 0, p.x, p.y)
      await api.dragEnd()
    },
    { x, y: wa.y + wa.height / 2 }
  )
}

test('首次启动：已有录制目录（旧版升级）写入 zh，全新安装写入 system', async () => {
  for (const [had, expected] of [
    [true, 'zh'],
    [false, 'system']
  ] as const) {
    rmSync(join(tmp, 'rec'), { recursive: true, force: true })
    if (had) mkdirSync(join(tmp, 'rec'), { recursive: true })
    await launch(null)
    const file = join(await (app as ElectronApplication).evaluate(({ app: a }) => a.getPath('userData')), 'lang.json')
    expect(existsSync(file)).toBe(true)
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ language: expected })
    await app?.close()
    app = null
  }
})

test('英文控制条：横排、窗口面板、竖排、录制中、出错卡；运行中切换语言', async () => {
  test.setTimeout(90000)
  await launch('en')
  await stubPermissions('denied')
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await expect(hud.locator('#mic-note')).toBeVisible()
  await expect(hud.locator('html')).toHaveAttribute('lang', 'en')
  await expectEnglishAndFits(hud, 'hud-mic-denied')
  if (process.platform !== 'win32') {
    await stubPermissions('granted', true, '')
    await hud.reload()
    await expect(hud.locator('#mic-note')).toHaveText('No microphone found. Recording without the microphone.')
    await expectEnglishAndFits(hud, 'hud-mic-no-device')
  }
  await stubPermissions()
  await hud.reload()
  await expect(hud.locator('#record-btn')).toContainText('Record')
  await expectEnglishAndFits(hud, 'hud-horizontal')

  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(1)
  await expectEnglishAndFits(hud, 'hud-window-drawer')

  // 运行中切换：界面立即变，不用重开
  await setLang(hud, 'zh')
  await expect(hud.locator('#record-btn')).toContainText('开始录制')
  await expect(hud.locator('html')).toHaveAttribute('lang', 'zh-CN')
  await setLang(hud, 'en')
  await expect(hud.locator('#record-btn')).toContainText('Record')
  await hud.locator('#source-display').click()

  for (const side of ['right', 'left'] as const) {
    await dragHudTo(hud, side)
    await expect(hud.locator('#hud-card')).toHaveClass(new RegExp(`v-${side}`))
    await expectEnglishAndFits(hud, `hud-vertical-${side}`)
    await hud.locator('button[aria-label="Close"]').focus()
  }
  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(1)
  await expectEnglishAndFits(hud, 'hud-vertical-drawer')
  await hud.locator('#source-display').click()

  const session = join(tmp, 'rec', 'x')
  for (const state of ['recording', 'stopping'] as const) {
    await pushState({ state, sessionDir: session, startedAt: Date.now() - 42_000, error: null })
    await expect(hud.locator('#stop-btn')).toBeVisible()
    await expectEnglishAndFits(hud, `hud-vertical-${state}`)
  }
  await pushState({ state: 'error', sessionDir: session, startedAt: null, error: 'window closed' })
  await expect(hud.getByRole('alert')).toContainText('the recorded window was closed')
  await expectEnglishAndFits(hud, 'hud-vertical-error')

  await pushState({ state: 'idle', sessionDir: null, startedAt: null, error: null })
  await (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('view=hud')) w.hide()
  })
  await (app as ElectronApplication).evaluate(({ app: a }) => a.emit('activate'))
  await expect(hud.locator('#hud-card')).not.toHaveClass(/\bv\b/)
  for (const state of ['recording', 'stopping'] as const) {
    await pushState({ state, sessionDir: session, startedAt: Date.now() - 3_735_000, error: null })
    await expect(hud.locator('#stop-btn')).toBeVisible()
    await expectEnglishAndFits(hud, `hud-horizontal-${state}`)
  }
  await pushState({ state: 'error', sessionDir: null, startedAt: null, error: 'boom' })
  await expect(hud.getByRole('alert')).toBeVisible()
  await expectEnglishAndFits(hud, 'hud-horizontal-error')
})

async function openEditor(dir: string, w: number, h: number): Promise<Page> {
  const a = app as ElectronApplication
  const pagePromise = a.waitForEvent('window', { predicate: (p) => p.url().includes('view=editor') })
  await a.evaluate(
    ({ BrowserWindow }, o) => {
      const win = new BrowserWindow({
        width: o.w,
        height: o.h,
        useContentSize: true,
        enableLargerThanScreen: true,
        x: 0,
        y: 0,
        webPreferences: { preload: o.preload, contextIsolation: true, sandbox: true, backgroundThrottling: false }
      })
      void win.loadFile(o.page, { query: { view: 'editor', dir: o.dir } })
    },
    { w, h, dir, preload: join(ROOT, 'out/preload/index.js'), page: join(ROOT, 'out/renderer/index.html') }
  )
  const page = await pagePromise
  await page.setViewportSize({ width: w, height: h })
  return page
}

/** 经正常的目录放行后打开（Windows#openEditor 不直接暴露给测试，这里把目录放在录制根目录下） */
function newSession(name: string): string {
  const dir = join(tmp, 'rec', name)
  cpSync(FIXTURE, dir, { recursive: true })
  return dir
}

for (const [w, h] of [
  [1440, 900],
  [1100, 700]
] as const) {
  test(`英文编辑器与导出对话框 ${w}×${h}`, async () => {
    test.setTimeout(120000)
    test.skip(noGpu(), NO_GPU_REASON)
    mkdirSync(join(tmp, 'out'), { recursive: true })
    const dir = newSession('session-1')
    await launch('en')
    const page = await openEditor(dir, w, h)
    await expect(page.locator('#preview-canvas')).toBeVisible({ timeout: 30000 })
    const compact = w < 1260
    const size = `${w}x${h}`
    await expectEnglishAndFits(page, `editor-${size}`)
    await page.locator('[data-zoom-id]').first().click()
    await expectEnglishAndFits(page, `editor-${size}-zoom-selected`)
    if (compact) {
      for (const tab of ['Style', 'Cursor']) {
        await page.getByRole('radio', { name: tab, exact: true }).click()
        await expectEnglishAndFits(page, `editor-${size}-${tab}`)
      }
      await page.getByRole('radio', { name: 'Style', exact: true }).click()
    }
    await page.getByRole('radio', { name: 'Image', exact: true }).click()
    await expectEnglishAndFits(page, `editor-${size}-wallpaper`)

    await page.locator('#export-btn').click()
    await expect(page.getByTestId('export-dialog')).toBeVisible()
    await expectEnglishAndFits(page, `export-${size}-choose`)
    await (app as ElectronApplication).evaluate(() => {
      process.env['SCREENRECORDING_EXPORT_FAIL'] = 'enospc'
    })
    await page.getByTestId('export-start').click()
    await expect(page.getByTestId('export-error')).toContainText('not enough disk space', { timeout: 30000 })
    await expectEnglishAndFits(page, `export-${size}-failed`)
    // 失败文字是界面文字：切换语言后跟着变
    await setLang(page, 'zh')
    await expect(page.getByTestId('export-error')).toContainText('磁盘空间不足')
    await setLang(page, 'en')
    await (app as ElectronApplication).evaluate(() => {
      delete process.env['SCREENRECORDING_EXPORT_FAIL']
    })
    await page.getByTestId('export-retry').click()
    await expect(page.getByTestId('export-dialog')).toHaveAttribute('data-phase', 'running')
    await expectEnglishAndFits(page, `export-${size}-running`)
    await expect(page.getByTestId('export-dialog')).toHaveAttribute('data-phase', 'done', { timeout: 60000 })
    await expectEnglishAndFits(page, `export-${size}-done`)
  })
}

test('英文编辑器打不开录制时的提示', async () => {
  await launch('en')
  const page = await openEditor(join(tmp, 'rec', 'missing'), 1100, 700)
  await expect(page.locator('#editor-error')).toContainText('Recording folder not found')
  await expectEnglishAndFits(page, 'editor-error')
})

test('英文权限窗口；切换语言后标题、Dock 菜单、页面立即变', async () => {
  test.skip(process.platform === 'win32', 'Windows 没有屏幕录制权限，不会打开权限窗口')
  test.setTimeout(60000)
  await launch('en', { FAKE_RECORDER_MODE: 'no-screen' })
  await stubPermissions('granted', false)
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#record-btn')).toHaveAttribute('aria-disabled', 'true', { timeout: 20000 })
  await expectEnglishAndFits(hud, 'hud-screen-blocked')
  await hud.locator('#record-btn').click({ force: true })
  const perms = await viewPage('permissions')
  await expect(perms.locator('#perm-screen')).toContainText('Not allowed')
  await expectEnglishAndFits(perms, 'permissions')
  expect(await perms.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0)

  const native = (): Promise<{ title: string; dock: string[] }> =>
    (app as ElectronApplication).evaluate(({ app: a, BrowserWindow }) => ({
      title: BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('view=permissions'))?.getTitle() ?? '',
      dock: a.dock?.getMenu()?.items.map((i) => i.label) ?? []
    }))
  const mac = process.platform === 'darwin'
  expect(await native()).toEqual({ title: 'Permissions', dock: mac ? ['Start recording', 'Open recordings folder', 'Settings…'] : [] })
  await setLang(perms, 'zh')
  await expect(perms.locator('h1')).toHaveText('开启系统权限')
  expect(await native()).toEqual({ title: '权限引导', dock: mac ? ['开始录制', '打开录制文件夹', '设置…'] : [] })
  await setLang(perms, 'en')
  await expect(perms.locator('h1')).toHaveText('Allow system permissions')
})
