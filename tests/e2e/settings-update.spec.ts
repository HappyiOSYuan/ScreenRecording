// 设置窗口、更新小窗和它们的入口。更新状态经开发版的测试钩子注入，更新源是临时目录里的文件，不访问外网。
// 各画板状态的截图在 test-artifacts/c3/{zh-light,zh-dark,en-light}/。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { APP_ID } from '../../src/shared/app'
import { makeFakeApp, makeFeed } from '../fixtures/fakeApp.mjs'
import { isolatedLogEnv, isolatedUserData } from './userData'

const ROOT = join(__dirname, '../..')
const FAKE = join(__dirname, '../fixtures/fake-recorder.mjs')
const ART = join(ROOT, 'test-artifacts/c3')
const CURRENT = (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version
const MODES = [
  { name: 'zh-light', lang: 'zh', theme: 'light' },
  { name: 'zh-dark', lang: 'zh', theme: 'dark' },
  { name: 'en-light', lang: 'en', theme: 'light' }
] as const
type Mode = (typeof MODES)[number]

let tmp: string
let app: ElectronApplication
let launchArgs: string[]

test.beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-c3-'))
  mkdirSync(join(tmp, 'feed'))
  mkdirSync(join(tmp, 'installed'))
  launchArgs = [ROOT, ...isolatedUserData()]
})
test.afterEach(async () => {
  await app?.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy())).catch(() => undefined)
  await app?.close().catch(() => undefined)
  rmSync(tmp, { recursive: true, force: true })
})

/** 主进程里测试钩子的形状（只列用到的） */
interface Hook {
  updater: Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  notifier: Record<string, any> // eslint-disable-line @typescript-eslint/no-explicit-any
  windows: { trayLabels: string[]; trayHasDot: boolean }
  handlers: Record<'onOpenSettings' | 'onOpenUpdate' | 'onCheckUpdates' | 'onStartRecording', () => void>
}

async function launch(env: Record<string, string> = {}): Promise<Page> {
  app = await electron.launch({
    args: launchArgs,
    env: {
      ...process.env,
      ...isolatedLogEnv(),
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      SCREENRECORDING_RECORDER_BIN: FAKE,
      FAKE_RECORDER_MODE: 'normal',
      SCREENRECORDING_TEST_CLOSE_CHOICE: 'save',
      // 更新相关的一切都只落在临时目录里
      SCREENRECORDING_UPDATE_FEED: join(tmp, 'feed'),
      SCREENRECORDING_UPDATE_BUNDLE: join(tmp, 'installed', 'ScreenRecording.app'),
      SCREENRECORDING_UPDATE_DIR: join(tmp, 'downloads'),
      SCREENRECORDING_UPDATE_TRASH: join(tmp, 'trash'),
      ...env
    }
  })
  const hud = await viewPage('hud')
  await expect.poll(() => app.evaluate(() => !!(globalThis as { __testApp?: unknown }).__testApp)).toBe(true)
  // 不让定时检查在测试中途改状态；不打开真的浏览器和系统设置
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __testApp: Hook; __opened: string[] }
    g.__testApp.updater['stop']()
    g.__opened = []
    shell.openExternal = async (url: string) => void g.__opened.push(url)
  })
  return hud
}

const findPage = (view: string): Page | undefined => app.windows().find((p) => !p.isClosed() && p.url().includes(`view=${view}`))
async function viewPage(view: string): Promise<Page> {
  await expect.poll(() => !!findPage(view), { timeout: 20000 }).toBe(true)
  return findPage(view) as Page
}
const windowCount = (view: string): Promise<number> =>
  app.evaluate(
    ({ BrowserWindow }, v) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes(`view=${v}`)).length,
    view
  )
const windowInfo = (view: string): Promise<{ visible: boolean; title: string; inside: boolean }> =>
  app.evaluate(({ BrowserWindow, screen }, v) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(`view=${v}`))!
    const b = w.getBounds()
    const wa = screen.getDisplayMatching(b).workArea
    return {
      visible: w.isVisible(),
      title: w.getTitle(),
      inside: b.x >= wa.x && b.y >= wa.y && b.x + b.width <= wa.x + wa.width && b.y + b.height <= wa.y + wa.height
    }
  }, view)

type Action = 'onOpenSettings' | 'onOpenUpdate' | 'onCheckUpdates'
const menuAction = (name: Action): Promise<void> =>
  app.evaluate((_e, n) => (globalThis as unknown as { __testApp: Hook }).__testApp.handlers[n](), name)

async function openWindow(view: 'settings' | 'update'): Promise<Page> {
  await menuAction(view === 'settings' ? 'onOpenSettings' : 'onOpenUpdate')
  const page = await viewPage(view)
  await expect.poll(async () => (await windowInfo(view)).visible, { timeout: 10000 }).toBe(true)
  return page
}

interface Inject {
  state: Record<string, unknown>
  notes?: string
  skipped?: string
  checkedAt?: number | 'now'
}
/** 直接给更新器一个状态：页面、菜单、图标都按它走 */
const inject = (i: Inject): Promise<void> =>
  app.evaluate((_e, a) => {
    const u = (globalThis as unknown as { __testApp: Hook }).__testApp.updater
    u['found'] =
      a.notes === undefined
        ? null
        : { version: '9.9.9', notes: a.notes, date: '', size: 81_600_000, htmlUrl: 'https://github.com/test/releases', zip: null, zipUrl: '' }
    u['prefs'] = { ...u['prefs'], skippedVersion: a.skipped ?? '' }
    u['lastCheckedAt'] = a.checkedAt === 'now' ? Date.now() : (a.checkedAt ?? 0)
    u['sayError'] = null
    u['set'](a.state)
  }, i)

const updateState = (): Promise<string> =>
  app.evaluate(() => (globalThis as unknown as { __testApp: Hook }).__testApp.updater['snapshot']().state.kind as string)

const setMode = async (pages: Page[], mode: Mode): Promise<void> => {
  await app.evaluate(({ nativeTheme }, theme) => (nativeTheme.themeSource = theme), mode.theme)
  for (const p of pages) {
    await p.emulateMedia({ colorScheme: mode.theme })
    await p.evaluate((l) => (window as unknown as { api: { lang: { set(v: string): Promise<unknown> } } }).api.lang.set(l), mode.lang)
  }
}

/** 文字不被截断、不伸出窗口；英文下没有中文（语言选项「简体中文」除外）。可滚动区域里只查左右。 */
async function shoot(page: Page, mode: Mode, name: string): Promise<void> {
  await page.waitForTimeout(350) // 等进场动画
  mkdirSync(join(ART, mode.name), { recursive: true })
  await page.screenshot({ path: join(ART, mode.name, `${name}.png`) })
  const problems = await page.evaluate((english) => {
    const han = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/
    const out: string[] = []
    if (english) {
      if (han.test(document.title)) out.push(`document.title: ${document.title}`)
      for (const el of document.body.querySelectorAll('*'))
        for (const a of ['aria-label', 'title', 'aria-valuetext', 'alt']) {
          const v = el.getAttribute(a)
          if (v && han.test(v)) out.push(`${a}: ${v}`)
        }
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const text = n.textContent?.trim() ?? ''
      const parent = n.parentElement
      if (!text || !parent) continue
      if (english && han.test(text) && text !== '简体中文') out.push(`chinese: ${text}`)
      const range = document.createRange()
      range.selectNodeContents(n)
      const rects = [...range.getClientRects()]
      const r = range.getBoundingClientRect()
      if (r.width === 0) continue
      if (r.left < -1 || r.right > innerWidth + 1) out.push(`outside window: ${text}`)
      let scrolls = false
      for (let e: Element | null = parent; e && e !== document.body; e = e.parentElement) {
        const s = getComputedStyle(e)
        const b = e.getBoundingClientRect()
        const clips = e.matches('button') || s.overflowX !== 'visible' || s.overflowY !== 'visible'
        if (s.overflowY === 'auto') scrolls = true
        if (clips && (r.left < b.left - 1 || r.right > b.right + 1)) out.push(`clipped: ${text}`)
        if (clips && !scrolls && (r.top < b.top - 2 || r.bottom > b.bottom + 2)) out.push(`clipped vertically: ${text}`)
      }
      if (!scrolls && r.bottom > innerHeight + 1) out.push(`below window: ${text}`)
      if (parent.closest('button') && rects.length > 1) out.push(`wrapped in button: ${text}`)
    }
    for (const b of document.querySelectorAll<HTMLElement>('button, [role="radiogroup"]'))
      if (b.clientWidth > 0 && b.scrollWidth > b.clientWidth + 1) out.push(`overflow: ${b.textContent?.trim()}`)
    if (document.documentElement.scrollWidth > innerWidth) out.push('horizontal scroll')
    return out
  }, mode.lang === 'en')
  expect(problems, `${mode.name}/${name}`).toEqual([])
}

const NOTES_SHORT = '- 新增应用更新：启动后自动检查，支持后台下载\n- 新增系统通知：三类提醒，可单独开关\n- 新增中英文界面，切换后立即生效'
const NOTES_SHORT_EN = '- In-app updates with background download\n- System notifications, each can be turned off\n- Chinese and English interface'
const long = (s: string): string => `## 新增功能\n\n${s}\n\n## 改进与修复\n\n${s}\n\n${s}`

test('设置窗口各画板状态：截图、没有截断、尺寸 560×576', async () => {
  test.setTimeout(150000)
  await launch()
  const page = await openWindow('settings')
  expect(await page.evaluate(() => [innerWidth, innerHeight])).toEqual([560, 576])
  expect((await windowInfo('settings')).inside).toBe(true)

  const today = new Date()
  today.setHours(0, 5, 0, 0)
  const boards: [string, Inject, boolean?][] = [
    ['settings-1-normal', { state: { kind: 'idle' }, checkedAt: today.getTime() }],
    ['settings-2-checking', { state: { kind: 'checking' } }],
    ['settings-3-1-latest', { state: { kind: 'up-to-date', checkedAt: 1 }, checkedAt: 'now' }],
    [
      'settings-3-2-failed',
      { state: { kind: 'error', errorKind: 'network', message: '', fallbackUrl: '', phase: 'check' }, checkedAt: today.getTime() }
    ],
    ['settings-3-3-new', { state: { kind: 'available', version: '9.9.9' }, notes: NOTES_SHORT, checkedAt: 'now' }],
    ['settings-3-4-skipped', { state: { kind: 'up-to-date', checkedAt: 1 }, skipped: '9.9.9', checkedAt: today.getTime() }],
    ['settings-3-5-never', { state: { kind: 'idle' } }]
  ]
  for (const mode of MODES) {
    await setMode([page], mode)
    for (const [name, injected] of boards) {
      await inject(injected)
      await shoot(page, mode, name)
      // 常规状态不需要滚动；出现提示条或英文折行时内容区可以纵向滚动
      const overflow = await page.locator('main.body').evaluate((el) => el.scrollHeight - el.clientHeight)
      if (mode.lang === 'zh') expect(overflow, name).toBeLessThanOrEqual(0)
    }
    await inject({ state: { kind: 'idle' }, checkedAt: today.getTime() })
    await page.locator('#auto-check').click()
    await expect(page.locator('#download-mode')).toHaveAttribute('aria-disabled', 'true')
    await expect(page.locator('#download-mode button').first()).toBeDisabled()
    await expect(page.locator('#install-on-quit')).toBeEnabled()
    await shoot(page, mode, 'settings-4-auto-off')
    await page.locator('#auto-check').click()

    // 系统通知：平时不提示；弹出失败才提示；开关不禁用
    await expect(page.locator('#notify-warning')).toHaveCount(0)
    await app.evaluate(() => {
      const n = (globalThis as unknown as { __testApp: Hook }).__testApp.notifier
      n['lastError'] = 'not allowed'
      n['host'].push(n['snapshot']())
    })
    await expect(page.locator('#notify-warning .strip-text')).toHaveText(
      mode.lang === 'en'
        ? 'The last notification could not be shown. Check your system notification settings.'
        : '上次通知没能弹出，请检查系统的通知设置'
    )
    await expect(page.locator('#notify-exportDone')).toBeEnabled()
    await shoot(page, mode, 'settings-5-notify-failed')
    await page.locator('#notify-warning button').click()
    await expect
      .poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.at(-1) ?? ''))
      .toMatch(/notifications/i)
    await app.evaluate(() => {
      const n = (globalThis as unknown as { __testApp: Hook }).__testApp.notifier
      n['lastError'] = ''
      n['host'].push(n['snapshot']())
    })
    await expect(page.locator('#notify-warning')).toHaveCount(0)
  }
})

test('更新小窗各画板状态：截图、没有截断、高度随内容且在工作区内', async () => {
  test.setTimeout(150000)
  await launch()
  await inject({ state: { kind: 'available', version: '9.9.9' }, notes: NOTES_SHORT })
  const page = await openWindow('update')

  const err = (errorKind: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    kind: 'error',
    errorKind,
    message: '',
    fallbackUrl: '',
    phase: 'download',
    version: '9.9.9',
    ...extra
  })
  const downloading = (total: number, bytes: number): Record<string, unknown> => ({
    kind: 'downloading',
    version: '9.9.9',
    percent: total ? (bytes / total) * 100 : 0,
    bytes,
    total,
    speed: 3_984_588
  })
  const heights: Record<string, [number, number]> = {
    'update-7-available': [250, 300],
    'update-7-long-notes': [340, 380],
    'update-8-downloading': [170, 200],
    'update-8-unknown-size': [170, 200],
    'update-9-ready': [148, 165],
    'update-10-1-network': [200, 260],
    'update-10-2-verify': [200, 260],
    'update-10-3-permission': [200, 260],
    'update-10-4-dmg': [200, 260]
  }
  for (const mode of MODES) {
    await setMode([page], mode)
    const notes = mode.lang === 'en' ? NOTES_SHORT_EN : NOTES_SHORT
    const boards: [string, Record<string, unknown>, string][] = [
      ['update-7-available', { kind: 'available', version: '9.9.9' }, notes],
      ['update-7-long-notes', { kind: 'available', version: '9.9.9' }, mode.lang === 'en' ? long(notes).replace('新增功能', 'New').replace('改进与修复', 'Fixes') : long(notes)],
      ['update-8-downloading', downloading(81_600_000, 50_500_000), notes],
      ['update-8-unknown-size', downloading(0, 1_468_000), notes],
      ['update-9-ready', { kind: 'ready', version: '9.9.9' }, notes],
      ['update-10-1-network', err('network'), notes],
      ['update-10-2-verify', err('verify'), notes],
      ['update-10-3-permission', err('location', { reason: 'dir' }), notes],
      ['update-10-4-dmg', err('location', { reason: 'dmg' }), notes]
    ]
    for (const [name, state, body] of boards) {
      await inject({ state, notes: body })
      const [min, max] = heights[name]
      // 窗口高度等于内容高度
      await expect
        .poll(() => page.evaluate(() => Math.abs(innerHeight - (document.querySelector('.upd') as HTMLElement).offsetHeight)), {
          message: name
        })
        .toBe(0)
      const h = await page.evaluate(() => innerHeight)
      expect(h, `${mode.name}/${name}`).toBeGreaterThanOrEqual(min)
      expect(h, `${mode.name}/${name}`).toBeLessThanOrEqual(max)
      expect(await page.evaluate(() => innerWidth)).toBe(420)
      expect((await windowInfo('update')).inside).toBe(true)
      if (name === 'update-7-long-notes') {
        await expect(page.locator('.notes-scroll')).toHaveAttribute('tabindex', '0')
        const box = await page.locator('.notes-scroll').evaluate((el) => [el.clientHeight, el.scrollHeight])
        expect(box[0]).toBeLessThanOrEqual(168)
        expect(box[1]).toBeGreaterThan(168)
      }
      await shoot(page, mode, name)
    }
  }
})

test('更新说明是外部内容：脚本和图片不生效，只有 https 链接能点、用系统浏览器打开', async () => {
  await launch()
  const notes = [
    '<img src=x onerror="window.__pwned=1"><script>window.__pwned=1</script>',
    '- [好链接](https://example.com/a) [坏链接](javascript:window.__pwned=1) [明文](http://example.com)',
    '- ![图](https://example.com/p.png) **粗** `code`',
    'x'.repeat(5000)
  ].join('\n\n')
  await inject({ state: { kind: 'available', version: '9.9.9' }, notes })
  const page = await openWindow('update')
  const box = page.locator('.release-notes')
  await expect(box).toContainText('<script>window.__pwned=1</script>')
  await expect(box.locator('img, script')).toHaveCount(0)
  await expect(box.locator('a')).toHaveCount(1)
  await expect(box.locator('strong')).toHaveText('粗')
  await expect(box.locator('code')).toHaveText('code')
  await box.locator('a').click()
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual(['https://example.com/a'])
  expect(page.url()).toContain('view=update')
  await page.evaluate(() =>
    (window as unknown as { api: { appWindows: { openExternal(u: string): Promise<void> } } }).api.appWindows.openExternal('file:///etc/passwd')
  )
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined()
  expect(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened.length)).toBe(1)
  // 超长内容不撑大窗口
  expect(await page.evaluate(() => [innerWidth, document.documentElement.scrollWidth, innerHeight <= 380])).toEqual([420, 420, true])
})

test('改设置后重启仍在；切换语言后两个窗口和各处菜单立即变', async () => {
  test.setTimeout(90000)
  await launch()
  let settings = await openWindow('settings')
  await inject({ state: { kind: 'available', version: '9.9.9' }, notes: NOTES_SHORT })
  const update = await openWindow('update')

  const native = (): Promise<{ app: string[]; dock: string[]; tray: string[] }> =>
    app.evaluate(({ app: a, Menu }) => ({
      app: (Menu.getApplicationMenu()?.items ?? []).flatMap((i) => [i.label, ...(i.submenu?.items ?? []).map((s) => s.label).filter(Boolean)]),
      dock: a.dock?.getMenu()?.items.map((i) => i.label) ?? [],
      tray: (globalThis as unknown as { __testApp: Hook }).__testApp.windows.trayLabels
    }))
  const mac = process.platform === 'darwin'
  expect((await native()).tray).toEqual(['开始录制', '打开录制文件夹', '有新版本 9.9.9…', '设置…', '检查更新…', '退出 ScreenRecording'])
  if (mac) {
    expect((await native()).app).toEqual(
      ['ScreenRecording', '关于 ScreenRecording', '设置…', '检查更新…', '隐藏 ScreenRecording', '退出 ScreenRecording'].concat(
        ['编辑', '撤销', '重做', '剪切', '拷贝', '粘贴', '全选', '窗口', '最小化', '关闭']
      )
    )
    expect((await native()).dock).toEqual(['开始录制', '打开录制文件夹', '设置…'])
  }

  await settings.getByRole('radio', { name: 'English' }).click()
  await expect(settings.locator('h2').first()).toHaveText('Language')
  await expect(update.locator('h1')).toHaveText('Version 9.9.9 available')
  await expect.poll(async () => (await windowInfo('settings')).title).toBe('Settings')
  expect((await windowInfo('update')).title).toBe('App update')
  expect((await native()).tray).toContain('Settings…')
  if (mac) {
    expect((await native()).app).toContain('Check for updates…')
    expect((await native()).dock).toContain('Settings…')
  }

  await settings.locator('#notify-exportDone').click()
  await settings.locator('#notify-recordingInterrupted').click()
  await settings.locator('#download-mode').getByRole('radio', { name: 'Notify only' }).click()
  await settings.locator('#install-on-quit').click()
  await settings.locator('#auto-check').click()
  await expect(settings.locator('#auto-check')).toHaveAttribute('aria-checked', 'false')

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
  await app.close()
  await launch()
  settings = await openWindow('settings')
  await expect(settings.getByRole('radio', { name: 'English' })).toHaveAttribute('aria-checked', 'true')
  for (const [id, on] of [
    ['notify-exportDone', 'false'],
    ['notify-newVersion', 'true'],
    ['notify-recordingInterrupted', 'false'],
    ['auto-check', 'false'],
    ['install-on-quit', 'false']
  ])
    await expect(settings.locator(`#${id}`)).toHaveAttribute('aria-checked', on)
  await expect(settings.locator('#download-mode').getByRole('radio', { name: 'Notify only' })).toHaveAttribute('aria-checked', 'true')
})

/** 写一个本地更新源的版本信息（不带更新包：只用于检查） */
function writeFeed(version: string): void {
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  const file = process.platform === 'win32' ? `ScreenRecording-${version}-win-x64.exe` : `ScreenRecording-${version}-${arch}.zip`
  const yml = `version: ${version}\nfiles:\n  - url: ${file}\n    sha512: AAAA\n    size: 10\npath: ${file}\nsha512: AAAA\n`
  writeFileSync(join(tmp, 'feed', 'latest-mac.yml'), yml)
  writeFileSync(join(tmp, 'feed', 'latest.yml'), yml)
}

test('入口：两个窗口都只开一个；菜单检查更新按结果开窗；通知点击开小窗；跳过与恢复', async () => {
  test.skip(process.platform !== 'darwin', 'Windows 的检查走 electron-updater 的安装目录判断，应用菜单只有 mac 有')
  test.setTimeout(90000)
  await launch()
  const tray = (): Promise<{ labels: string[]; dot: boolean }> =>
    app.evaluate(() => {
      const w = (globalThis as unknown as { __testApp: Hook }).__testApp.windows
      return { labels: w.trayLabels, dot: w.trayHasDot }
    })

  // 检查失败 → 设置窗口
  await menuAction('onCheckUpdates')
  const settings = await viewPage('settings')
  await expect(settings.locator('#check-failed')).toBeVisible()
  expect(await windowCount('update')).toBe(0)

  // 已是最新 → 设置窗口（已开着就聚焦它）
  writeFeed(CURRENT)
  await menuAction('onCheckUpdates')
  await expect(settings.getByText('已是最新')).toBeVisible()
  expect(await windowCount('settings')).toBe(1)
  expect(await tray()).toMatchObject({ dot: false })

  // 有新版本 → 更新小窗；菜单多一项、图标带圆点
  await settings.locator('#download-mode').getByRole('radio', { name: '只提醒' }).click()
  writeFeed('9.9.9')
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0].submenu!.items.find((i) => i.label === '检查更新…')!.click())
  let update = await viewPage('update')
  await expect(update.locator('h1')).toHaveText('发现新版本 9.9.9')
  await expect.poll(async () => (await tray()).labels).toContain('有新版本 9.9.9…')
  expect((await tray()).dot).toBe(true)
  await expect(settings.locator('#view-update')).toBeVisible()
  await settings.locator('#view-update').click()
  await menuAction('onOpenUpdate')
  await app.evaluate(({ Menu }) => Menu.getApplicationMenu()!.items[0].submenu!.items.find((i) => i.label === '设置…')!.click())
  expect([await windowCount('settings'), await windowCount('update')]).toEqual([1, 1])

  // 跳过 → 小窗关闭，设置里写着跳过了，菜单项和圆点消失
  await update.locator('#skip').click()
  await expect.poll(() => windowCount('update')).toBe(0)
  await expect(settings.locator('#skipped')).toContainText('9.9.9')
  expect(await tray()).toMatchObject({ dot: false })
  await settings.locator('#view-skipped').click()
  update = await viewPage('update')
  await expect(update.locator('h1')).toHaveText('发现新版本 9.9.9')

  // 通知点击 → 更新小窗，不再打开下载页
  await update.keyboard.press('Escape').catch(() => undefined) // 按下即关窗，抬起时页面可能已经没了
  await expect.poll(() => windowCount('update')).toBe(0)
  await app.evaluate(() => {
    const g = globalThis as unknown as { __testApp: Hook; __testNotifications: { click(): void }[] }
    g.__testApp.notifier['newVersion']('9.9.9', 'available')
    g.__testNotifications.at(-1)!.click()
  })
  await viewPage('update')
  expect(await app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened)).toEqual([])
})

test('录制中和导出中不能重启更新，结束后恢复；开这两个窗口不影响录制', async () => {
  test.setTimeout(90000)
  const hud = await launch()
  await inject({ state: { kind: 'ready', version: '9.9.9' }, notes: NOTES_SHORT })
  const update = await openWindow('update')
  const restart = update.locator('#restart')
  await expect(restart).toBeEnabled()

  await hud.locator('#record-btn').click()
  await expect(restart).toBeDisabled() // 倒计时就算录制中
  await expect(update.locator('#busy')).toHaveText('当前正在录制，请停止录制后再重启更新')
  await expect(hud.locator('#state')).toHaveText('recording', { timeout: 20000 })
  await openWindow('settings')
  await expect(hud.locator('#state')).toHaveText('recording')
  for (const mode of MODES) {
    await setMode([update], mode)
    await shoot(update, mode, 'update-9-blocked-recording')
  }
  await setMode([update], MODES[0])

  await hud.locator('#stop-btn').click()
  const editor = await viewPage('editor')
  await expect(editor.locator('#export-btn')).toBeEnabled({ timeout: 20000 })
  await expect(restart).toBeEnabled()
  await expect(update.locator('#busy')).toHaveCount(0)

  const report = (exporting: boolean): Promise<void> =>
    editor.evaluate(
      (on) =>
        (window as unknown as { api: { editor: { report(r: Record<string, boolean>): void } } }).api.editor.report({
          ready: true,
          dirty: false,
          persisted: true,
          exporting: on
        }),
      exporting
    )
  await report(true)
  await expect(restart).toBeDisabled()
  await expect(update.locator('#busy')).toHaveText('当前正在导出视频，请等待导出完成后再重启更新')
  for (const mode of MODES) {
    await setMode([update], mode)
    await shoot(update, mode, 'update-9-blocked-export')
  }
  await setMode([update], MODES[0])
  await report(false)
  await expect(restart).toBeEnabled()
})

test('未保存时点「重启并更新」：走保存询问，取消后仍停在已下载好', async () => {
  test.skip(process.platform !== 'darwin', '替换应用的流程只有 mac 走这里')
  test.setTimeout(90000)
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  mkdirSync(join(tmp, 'build'))
  makeFakeApp(join(tmp, 'installed'), { version: '1.0.0', bundleId: APP_ID })
  makeFeed(join(tmp, 'feed'), makeFakeApp(join(tmp, 'build'), { version: '9.9.9', bundleId: APP_ID }), { version: '9.9.9', arch })
  const hud = await launch({ SCREENRECORDING_TEST_CLOSE_CHOICE: 'cancel' })
  await menuAction('onCheckUpdates')
  const update = await viewPage('update')
  await expect(update.locator('#restart')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  await expect(hud.locator('#state')).toHaveText('recording', { timeout: 20000 })
  await hud.locator('#stop-btn').click()
  const editor = await viewPage('editor')
  await expect(editor.locator('#export-btn')).toBeEnabled({ timeout: 20000 })
  await expect(update.locator('#restart')).toBeEnabled()

  await update.locator('#restart').click()
  await update.waitForTimeout(1500)
  expect(update.isClosed()).toBe(false)
  expect(editor.isClosed()).toBe(false)
  await expect(update.locator('[data-view="ready"]')).toBeVisible()
  expect(await updateState()).toBe('ready')
  // 取消之后照常能关掉小窗
  await update.locator('#later').click()
  await expect.poll(() => windowCount('update')).toBe(0)
  await app.evaluate(() => {
    process.env['SCREENRECORDING_TEST_CLOSE_CHOICE'] = 'save'
  })
})

test('上次检查时间重启后仍显示，与用户设置分开存', async () => {
  test.setTimeout(90000)
  writeFeed(CURRENT)
  await launch()
  const lastCheckedAt = (): Promise<number> =>
    app.evaluate(() => (globalThis as unknown as { __testApp: Hook }).__testApp.updater['snapshot']().lastCheckedAt as number)
  expect(await lastCheckedAt()).toBe(0)
  await menuAction('onCheckUpdates')
  await expect.poll(lastCheckedAt).toBeGreaterThan(0)
  const at = await lastCheckedAt()
  const userData = await app.evaluate(({ app: a }) => a.getPath('userData'))
  expect(JSON.parse(readFileSync(join(userData, 'update-state.json'), 'utf8'))).toEqual({ lastCheckedAt: at })

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().forEach((w) => w.destroy()))
  await app.close()
  await launch()
  expect(await lastCheckedAt()).toBe(at)
  const settings = await openWindow('settings')
  await expect(settings.locator('#last-checked')).toHaveText(/^上次检查：(刚刚|今天 \d{2}:\d{2}|.+ \d{2}:\d{2})$/)
})

test('键盘：设置窗口的 Tab 顺序、方向键、空格、回车、Esc', { tag: '@focus' }, async () => {
  await launch()
  await inject({ state: { kind: 'up-to-date', checkedAt: 1 }, skipped: '9.9.9', checkedAt: 'now' })
  const page = await openWindow('settings')
  const focused = (): Promise<string> =>
    page.evaluate(() => {
      const el = document.activeElement as HTMLElement
      return el.id || (el.getAttribute('role') === 'radio' ? `radio:${el.textContent?.trim()}` : el.tagName)
    })
  const order: string[] = []
  for (let i = 0; i < 9; i++) {
    await page.keyboard.press('Tab')
    order.push(await focused())
  }
  // 分段控件是一个单选组：Tab 进到当前选中的那项
  expect(order).toEqual([
    'radio:简体中文',
    'notify-exportDone',
    'notify-newVersion',
    'notify-recordingInterrupted',
    'check-update',
    'view-skipped',
    'auto-check',
    'radio:自动下载',
    'install-on-quit'
  ])
  await page.screenshot({ path: join(ART, 'zh-light', 'settings-13-focus.png') })

  await page.locator('#notify-newVersion').focus()
  await page.keyboard.press('Space')
  await expect(page.locator('#notify-newVersion')).toHaveAttribute('aria-checked', 'false')
  await page.keyboard.press('Enter')
  await expect(page.locator('#notify-newVersion')).toHaveAttribute('aria-checked', 'true')
  await page.locator('#download-mode [aria-checked="true"]').focus()
  await page.keyboard.press('ArrowRight')
  await expect(page.locator('#download-mode').getByRole('radio', { name: '只提醒' })).toBeFocused()
  await expect(page.locator('#download-mode').getByRole('radio', { name: '只提醒' })).toHaveAttribute('aria-checked', 'true')
  await page.keyboard.press('Escape').catch(() => undefined)
  await expect.poll(() => windowCount('settings')).toBe(0)
})

test('键盘：更新小窗的焦点循环、回车默认按钮、Esc 只关窗不取消下载', { tag: '@focus' }, async () => {
  await launch()
  await inject({ state: { kind: 'available', version: '9.9.9' }, notes: long(NOTES_SHORT) })
  let page = await openWindow('update')
  await expect(page.locator('.notes-scroll')).toHaveAttribute('tabindex', '0')
  const focused = (): Promise<string> => page.evaluate(() => document.activeElement?.id || document.activeElement?.className || '')
  const order: string[] = []
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab')
    order.push(await focused())
  }
  expect(order).toEqual(['notes-scroll', 'skip', 'download', 'notes-scroll'])
  await page.keyboard.press('Shift+Tab')
  expect(await focused()).toBe('download')

  // 把下载换成只记次数：回车触发默认按钮
  await app.evaluate(() => {
    const u = (globalThis as unknown as { __testApp: Hook; __downloads: number }).__testApp.updater
    ;(globalThis as unknown as { __downloads: number }).__downloads = 0
    u['download'] = async () => void (globalThis as unknown as { __downloads: number }).__downloads++
    u['cancel'] = () => {
      throw new Error('不应该取消下载')
    }
  })
  const downloads = (): Promise<number> => app.evaluate(() => (globalThis as unknown as { __downloads: number }).__downloads)
  await page.evaluate(() => (document.activeElement as HTMLElement).blur())
  await page.keyboard.press('Enter')
  await expect.poll(downloads).toBe(1)

  await inject({ state: { kind: 'downloading', version: '9.9.9', percent: 10, bytes: 1, total: 10, speed: 1 }, notes: NOTES_SHORT })
  await expect(page.locator('#cancel')).toBeVisible()
  await page.keyboard.press('Enter') // 下载中没有默认按钮
  await page.keyboard.press('Escape').catch(() => undefined) // 按下即关窗
  await expect.poll(() => windowCount('update')).toBe(0)
  expect(await updateState()).toBe('downloading')
  expect(await downloads()).toBe(1)
  // 再打开接着显示进度
  page = await openWindow('update')
  await expect(page.locator('h1')).toHaveText('正在下载 9.9.9')

  await inject({
    state: { kind: 'error', errorKind: 'verify', message: '', fallbackUrl: '', phase: 'download', version: '9.9.9' },
    notes: NOTES_SHORT
  })
  await expect(page.locator('#retry')).toHaveText('重新下载')
  await page.keyboard.press('Enter')
  await expect.poll(downloads).toBe(2)
})
