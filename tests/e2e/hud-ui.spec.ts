// T5b：控制条 / 窗口列表 / 倒计时 / 录制中长条 / 录制出错 / 权限引导 的界面截图（不做像素比对，供主控审）。
// 截图在 test-results/t5b/{light,dark}/ 下。用 fake-recorder 驱动状态。
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { deflateSync } from 'node:zlib'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData } from './userData'

const ROOT = join(__dirname, '../..')
const FAKE = join(__dirname, '../fixtures/fake-recorder.mjs')
const OUT = join(ROOT, 'test-results/t5b')
const SCHEMES = ['light', 'dark'] as const

let tmp: string
let app: ElectronApplication | null = null

test.beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-hudui-'))
})
test.afterEach(async () => {
  await app?.close().catch(() => undefined)
  app = null
  rmSync(tmp, { recursive: true, force: true })
})

async function launch(mode: string, env: Record<string, string> = {}): Promise<void> {
  app = await electron.launch({
    args: [ROOT, ...isolatedUserData()],
    env: {
      ...process.env,
      ...isolatedLogEnv(),
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      SCREENRECORDING_RECORDER_BIN: FAKE,
      FAKE_RECORDER_MODE: mode,
      ...env
    }
  })
  // 等主进程启动完（控制条出现）再往下：测试会替换主进程的 IPC 处理器，抢在主进程注册之前替换会让主进程注册时抛错、整个启动中断（没有任何窗口）
  await viewPage('hud')
}

async function viewPage(view: string, timeout = 20000): Promise<Page> {
  const a = app as ElectronApplication
  const match = (p: Page): boolean => p.url().includes(`view=${view}`)
  // 轮询窗口列表，不依赖「window」事件：窗口可能在调用前就已创建，但页面还没加载完 URL（事件已发过，等事件会白等）
  const deadline = Date.now() + timeout
  for (;;) {
    const found = a.windows().find(match)
    if (found) return found
    if (Date.now() > deadline) {
      const main = await a.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((w) => `${w.isVisible() ? 'V' : 'h'} ${w.webContents.getURL()}`)
      ).catch((e: unknown) => [`evaluate 失败 ${String(e)}`])
      throw new Error(`等不到 view=${view} 的窗口（${timeout}ms）；Playwright 窗口 ${JSON.stringify(a.windows().map((p) => p.url()))}；主进程窗口 ${JSON.stringify(main)}`)
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}

/** 浅色 + 深色各截一张；背景垫一块桌面色，透明窗口的阴影才看得出来。 */
async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.addStyleTag({ content: `html{background:${scheme === 'light' ? '#D4DCE8' : '#2A3140'} !important}` })
    await page.waitForTimeout(350) // 等进场动画
    mkdirSync(join(OUT, scheme), { recursive: true })
    await page.screenshot({ path: join(OUT, scheme, `${name}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

function crc32(buf: Buffer): number {
  let c = ~0
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return ~c >>> 0
}

/** 纯色 PNG（窗口缩略图占位）。 */
function solidPng(w: number, h: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(data.length)
    const td = Buffer.concat([Buffer.from(type), data])
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(crc32(td))
    return Buffer.concat([len, td, crc])
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0)
  ihdr.writeUInt32BE(h, 4)
  ihdr[8] = 8
  ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => rgb).flat())])
  const raw = Buffer.concat(Array.from({ length: h }, () => row))
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

async function stubSources(count = 5, degraded = false): Promise<void> {
  const dir = await (app as ElectronApplication).evaluate(({ app: a }) => `${a.getPath('temp')}/${a.getName()}-thumbs`)
  mkdirSync(dir, { recursive: true })
  const colors: [number, number, number][] = [
    [219, 234, 254],
    [241, 245, 249],
    [254, 249, 195],
    [24, 24, 27],
    [238, 242, 255]
  ]
  colors.forEach((c, i) => writeFileSync(join(dir, `${100 + i}.png`), solidPng(136, 88, c)))
  const titles: [string, string][] = [
    ['任务看板 – 青柚项目', 'Safari'],
    ['首页改版', 'Figma'],
    ['产品演示提纲', '备忘录'],
    ['ScreenRecording', '终端'],
    ['2026 第四季度全平台产品体验评审与多端走查记录（终稿修订版）', '青柚协同文档与研发项目管理桌面工作台']
  ]
  const all: [string, string][] = Array.from({ length: count }, (_, i) => titles[i] ?? [`窗口 ${i + 1}`, `应用 ${i + 1}`])
  await (app as ElectronApplication).evaluate(
    ({ ipcMain }, args: { dir: string; titles: [string, string][]; degraded: boolean }) => {
      ipcMain.removeHandler('recorder:sources')
      ipcMain.handle('recorder:sources', () => ({
        displays: [{ id: 1, main: true, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2 }],
        degraded: args.degraded,
        windows: (args.degraded ? [] : args.titles).map(([title, appName], i) => ({
          id: 100 + i,
          pid: 5000 + i,
          bundleId: `com.example.${i}`,
          appName,
          title,
          frame: { x: 0, y: 0, w: 800, h: 600 },
          onScreen: true,
          thumbnail: `${args.dir}/${100 + (i % 5)}.png`
        }))
      }))
    },
    { dir, titles: all, degraded }
  )
}

/** 向控制条窗口广播一条录制状态（模拟 RecorderService 的 state 事件）。 */
async function pushState(state: Record<string, unknown>): Promise<void> {
  await (app as ElectronApplication).evaluate(({ BrowserWindow }, s) => {
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send('recorder:state', s)
  }, state)
}

test('控制条：录制前 + 窗口列表（含超长标题）', async () => {
  test.setTimeout(60000)
  await launch('normal')
  await stubSources()
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await expect(hud.locator('#hud-card')).toBeVisible()
  await expect(hud.locator('#mic-name')).toHaveText('测试麦克风') // 设备名由录制程序提供
  // 窗口 = 长条宽 + 阴影留白；长条高 52
  await expect.poll(() => hud.locator('#hud-card').evaluate((el) => el.getBoundingClientRect().height)).toBe(52)
  const barW = await hud.locator('#hud-card').evaluate((el) => Math.ceil(el.getBoundingClientRect().width))
  await expect.poll(() => hud.evaluate(() => window.innerWidth)).toBe(barW + 96)
  await shoot(hud, '01-control-card')

  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(5)
  await expect.poll(() => hud.evaluate(() => window.innerWidth)).toBe(724 + 96)
  await expect(hud.locator('[data-window-id="100"]')).toHaveAttribute('aria-selected', 'true')
  // 超长标题只占一行并出现省略
  const long = hud.locator('[data-window-id="104"] .wtitle')
  expect(await long.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  expect(await long.evaluate((el) => el.getBoundingClientRect().height)).toBeLessThan(20)
  await expect
    .poll(() => hud.locator('[data-window-id="104"]').evaluate((el) => el.getBoundingClientRect().height)) // 等面板进场缩放结束
    .toBeGreaterThanOrEqual(68)
  // 打开窗口面板后整个窗口仍在 workArea 内
  const open = await hudBounds()
  const wa = await (app as ElectronApplication).evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
  expect(open.x).toBeGreaterThanOrEqual(wa.x)
  expect(open.y).toBeGreaterThanOrEqual(wa.y)
  expect(open.x + open.width).toBeLessThanOrEqual(wa.x + wa.width)
  expect(open.y + open.height).toBeLessThanOrEqual(wa.y + wa.height)
  await shoot(hud, '02-window-list')

  // 选第二个窗口，选中态跟着走；Esc 关闭控制条
  await hud.locator('[data-window-id="101"]').click()
  await expect(hud.locator('#source-window-label')).toHaveText('Figma') // 点选后面板收起，按钮显示所选 App
  await hud.keyboard.press('Escape')
  await expect
    .poll(() =>
      (app as ElectronApplication).evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('view=hud') && w.isVisible())
      )
    )
    .toBe(false)
})

test('麦克风关闭态与键盘可达', async () => {
  test.setTimeout(40000)
  await launch('normal')
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  const sw = hud.locator('#mic-switch')
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  await shoot(hud, '03-control-mic-off')
  // Tab 依次到达：关闭、整个屏幕、选择窗口、麦克风开关、开始录制（长条为横排，DOM 顺序即 Tab 顺序）
  await hud.locator('#hud-card').click({ position: { x: 3, y: 26 } })
  const order: string[] = []
  for (let i = 0; i < 6; i++) {
    await hud.keyboard.press('Tab')
    order.push(await hud.evaluate(() => document.activeElement?.id || document.activeElement?.getAttribute('aria-label') || ''))
  }
  expect(order.slice(0, 5)).toEqual(['关闭', 'source-display', 'source-window', 'mic-switch', 'record-btn'])
})

test('窗口面板：方向键在 2×2 网格内移动并选中', async () => {
  test.setTimeout(40000)
  await launch('normal')
  await stubSources()
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(5)
  const sel = hud.locator('[data-window-id="100"]')
  await expect(sel).toHaveAttribute('aria-selected', 'true')
  await sel.focus()
  await hud.keyboard.press('ArrowRight')
  await expect(hud.locator('[data-window-id="101"]')).toHaveAttribute('aria-selected', 'true')
  await hud.keyboard.press('ArrowDown')
  await expect(hud.locator('[data-window-id="103"]')).toHaveAttribute('aria-selected', 'true')
  await expect(hud.locator('[data-window-id="103"]')).toBeFocused()
  await hud.keyboard.press('ArrowLeft')
  await expect(hud.locator('[data-window-id="102"]')).toHaveAttribute('aria-selected', 'true')
  await hud.keyboard.press('ArrowUp')
  await expect(hud.locator('[data-window-id="100"]')).toHaveAttribute('aria-selected', 'true')
})

const CLEANUP = join(ROOT, 'test-artifacts/t8-cleanup')
async function cleanupShot(hud: Page, name: string): Promise<void> {
  mkdirSync(CLEANUP, { recursive: true })
  for (const scheme of SCHEMES) {
    await hud.emulateMedia({ colorScheme: scheme })
    await hud.addStyleTag({ content: `html{background:${scheme === 'light' ? '#D4DCE8' : '#2A3140'} !important}` })
    await hud.waitForTimeout(350)
    await hud.screenshot({ path: join(CLEANUP, `${name}-${scheme}.png`) })
  }
  await hud.emulateMedia({ colorScheme: 'light' })
}

test('窗口面板：选定后收起，按钮显示 App 名，再点展开，Enter 选择后收起', async () => {
  test.setTimeout(60000)
  await launch('normal')
  await stubSources()
  const { wa, fits } = await fakeDisplay(1280, 713)
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await (app as ElectronApplication).evaluate(({ app: a }) => {
    a.emit('activate')
  })
  await expect.poll(async () => (await hudBounds()).height).toBe(52 + 28 + 24)
  const btn = hud.locator('#source-window')
  const widthOf = (): Promise<number> => btn.evaluate((el) => el.getBoundingClientRect().width)
  const w0 = await widthOf()
  await expect(hud.locator('#source-window-label')).toHaveText('选择窗口')

  // 点选：面板消失，按钮显示 App 名并保持选中态
  await btn.click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(5)
  await hud.locator('[data-window-id="101"]').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(0)
  await expect(hud.locator('#source-window-label')).toHaveText('Figma')
  await expect(btn).toHaveAttribute('aria-checked', 'true')
  await expect.poll(async () => (await hudBounds()).height).toBe(52 + 28 + 24)
  if (fits) expectBottomCenter(await hudBounds(), wa, 48, 24)
  await cleanupShot(hud, 'window-collapsed')

  // 再点按钮重新展开，选中项高亮
  await btn.click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(5)
  await expect(hud.locator('[data-window-id="101"]')).toHaveAttribute('aria-selected', 'true')
  await expect.poll(async () => (await hudBounds()).width).toBe(724 + 96)
  await cleanupShot(hud, 'window-reopened')

  // 方向键只移动焦点（选中跟着走），不收起；Enter 才确认并收起
  await hud.locator('[data-window-id="101"]').focus()
  await hud.keyboard.press('ArrowDown')
  await expect(hud.locator('[data-window-id="103"]')).toHaveAttribute('aria-selected', 'true')
  await expect(hud.locator('[data-window-id]')).toHaveCount(5)
  await hud.keyboard.press('Enter')
  await expect(hud.locator('[data-window-id]')).toHaveCount(0)
  await expect(hud.locator('#source-window-label')).toHaveText('终端')

  // 超长 App 名：开头 + 省略号，按钮最多比原来宽 60px，长条仍在 workArea 内、底边 24、居中
  await btn.click()
  await hud.locator('[data-window-id="104"]').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(0)
  await expect(hud.locator('#source-window-label')).toHaveText('青柚协同文档与研发项目管理桌面工作台')
  const label = hud.locator('#source-window-label')
  expect(await label.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true)
  expect(await widthOf()).toBeLessThanOrEqual(w0 + 60 + 1)
  await expect.poll(async () => (await hudBounds()).width).toBeLessThan(724 + 96)
  if (fits) expectBottomCenter(await hudBounds(), wa, 48, 24)
  await cleanupShot(hud, 'window-long-name')

  // 切回整个屏幕：文字恢复
  await hud.locator('#source-display').click()
  await expect(hud.locator('#source-window-label')).toHaveText('选择窗口')
})

test('录制流程：倒计时（长条不动）→ 录制中长条（00:42 / 1:02:15）→ 出错卡', async () => {
  test.setTimeout(90000)
  await launch('crash')
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  const cd = await viewPage('countdown')
  await expect(cd.locator('.num')).toHaveText('3')
  await shoot(cd, '04-countdown')
  // 倒计时期间长条留在原位、原样（不再收起）
  await expect(hud.locator('#record-btn')).toBeVisible()
  expect(await hudVisibleNow()).toBe(true)
  // crash 模式：started 后 300ms 退出（不足 1 秒）→ 「没能开始」出错卡
  await expect(hud.locator('#error-message')).toBeVisible({ timeout: 20000 })
  await expect(hud.locator('#error-message')).toHaveText('录制没能开始：录制程序出错')
  await shoot(hud, '05-record-error')

  // 窗口被关闭的文案（画板 5）
  await pushState({ state: 'error', sessionDir: join(tmp, 'rec', 'x'), startedAt: null, error: 'window closed' })
  await expect(hud.locator('#error-message')).toHaveText('录制中断：被录制的窗口已关闭，已保存之前的内容')
  await shoot(hud, '06-record-error-window-closed')

  // 录制中长条：两种时长
  await pushState({ state: 'recording', sessionDir: join(tmp, 'rec', 'x'), startedAt: Date.now() - 42_000, error: null })
  await expect(hud.locator('#timer')).toHaveText(/^00:4[2-9]$/)
  await expect.poll(() => hud.evaluate(() => window.innerHeight)).toBe(52 + 28 + 24)
  await shoot(hud, '07-recording-0042')
  await pushState({ state: 'recording', sessionDir: join(tmp, 'rec', 'x'), startedAt: Date.now() - 3_735_000, error: null })
  await expect(hud.locator('#timer')).toHaveText(/^1:02:1[5-9]$/)
  await shoot(hud, '08-recording-10215')
  // 录制中长条：底边距 workArea 底部 24，整体在 workArea 内（水平位置见「原位停止」测试）
  const b = await (app as ElectronApplication).evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
    return { bounds: w?.getBounds(), wa: screen.getDisplayMatching(w?.getBounds() as Electron.Rectangle).workArea }
  })
  expect(b.bounds).toBeTruthy()
  const bb = b.bounds as Rect
  expect(Math.abs(b.wa.y + b.wa.height - (bb.y + bb.height - 24) - 24)).toBeLessThanOrEqual(2)
  expect(bb.x).toBeGreaterThanOrEqual(b.wa.x)
  expect(bb.x + bb.width).toBeLessThanOrEqual(b.wa.x + b.wa.width)
})

async function hudVisibleNow(): Promise<boolean> {
  return (app as ElectronApplication).evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('view=hud') && w.isVisible())
  )
}

type Rect = { x: number; y: number; width: number; height: number }
/** 内容区（窗口去掉阴影留白）底边距 workArea 底部 24±2，水平居中误差 ≤2，窗口整体在 workArea 内 */
function expectBottomCenter(win: Rect, wa: Rect, padX: number, padBottom: number): void {
  expect(Math.abs(wa.y + wa.height - (win.y + win.height - padBottom) - 24)).toBeLessThanOrEqual(2)
  expect(Math.abs(win.x + padX + (win.width - padX * 2) / 2 - (wa.x + wa.width / 2))).toBeLessThanOrEqual(2)
  expect(win.x).toBeGreaterThanOrEqual(wa.x)
  expect(win.y).toBeGreaterThanOrEqual(wa.y)
  expect(win.x + win.width).toBeLessThanOrEqual(wa.x + wa.width)
  expect(win.y + win.height).toBeLessThanOrEqual(wa.y + wa.height)
}

/** 把「鼠标所在显示器」换成指定 workArea 的假显示器（只在主进程里替换 screen 的查询函数） */
async function fakeDisplay(w: number, h: number): Promise<{ wa: Rect; fits: boolean }> {
  return (app as ElectronApplication).evaluate(({ screen }, size) => {
    const real = screen.getPrimaryDisplay().workArea
    const d = {
      id: 424242,
      bounds: { x: real.x, y: real.y, width: size.w, height: size.h },
      workArea: { x: real.x, y: real.y, width: size.w, height: size.h },
      scaleFactor: 2
    } as unknown as Electron.Display
    const s = screen as unknown as Record<string, unknown>
    s.getDisplayNearestPoint = () => d
    s.getDisplayMatching = () => d
    s.getAllDisplays = () => [d]
    return { wa: d.workArea, fits: size.w <= real.width && size.h <= real.height }
  }, { w, h })
}

async function hudBounds(): Promise<Rect> {
  return (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
    return (w as Electron.BrowserWindow).getBounds()
  })
}

const ART = join(ROOT, 'test-artifacts/t8-hud-bottom')
for (const [w, h] of [
  [1280, 713],
  [1440, 900]
] as const) {
  test(`控制条在屏幕下方：workArea ${w}×${h}（长条、窗口面板、录制中长条）`, async () => {
    test.setTimeout(60000)
    await launch('normal')
    await stubSources()
    // 假显示器比真实屏幕大时，系统会把窗口夹回真实屏幕：此时只截图，不断言位置
    const { wa, fits } = await fakeDisplay(w, h)
    const check = (b: Rect): void => {
      if (fits) expectBottomCenter(b, wa, 48, 24)
    }
    const hud = await viewPage('hud')
    await hud.reload()
    await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
    // 再次激活 App = 重新显示控制条，窗口按（假）显示器重新摆放
    await (app as ElectronApplication).evaluate(({ app: a }) => {
      a.emit('activate')
    })
    await expect.poll(async () => (await hudBounds()).height).toBe(52 + 28 + 24)
    const card = await hudBounds()
    expect(card.width).toBeGreaterThan(600)
    const cardBottom = card.y + card.height
    check(card)
    mkdirSync(ART, { recursive: true })
    const art = async (name: string): Promise<void> => {
      for (const scheme of SCHEMES) {
        await hud.emulateMedia({ colorScheme: scheme })
        await hud.addStyleTag({ content: `html{background:${scheme === 'light' ? '#D4DCE8' : '#2A3140'} !important}` })
        await hud.waitForTimeout(350)
        await hud.screenshot({ path: join(ART, `${w}x${h}-${name}-${scheme}.png`) })
      }
      await hud.emulateMedia({ colorScheme: 'light' })
    }
    await art('card')

    // 窗口面板向上展开：长条底边不动，窗口完整在 workArea 内
    await hud.locator('#source-window').click()
    await expect(hud.locator('[data-window-id]')).toHaveCount(5)
    await expect.poll(async () => (await hudBounds()).width).toBe(724 + 96)
    await expect.poll(async () => (await hudBounds()).height).toBeGreaterThan(card.height + 200)
    const open = await hudBounds()
    if (fits) expect(open.y + open.height).toBe(cardBottom)
    check(open)
    await art('panel')

    // 录制中长条：底边不动，右边缘与录制前一致
    await hud.locator('#source-display').click()
    await expect.poll(async () => (await hudBounds()).width).toBeLessThan(open.width)
    const before = await hudBounds()
    const barRightBefore = before.x + before.width - 48
    await pushState({ state: 'recording', sessionDir: join(tmp, 'rec', 'x'), startedAt: Date.now() - 42_000, error: null })
    await expect(hud.locator('#timer')).toBeVisible()
    await expect.poll(async () => (await hudBounds()).width).toBeGreaterThan(before.width)
    const cap = await hudBounds()
    expect(cap.height).toBe(52 + 28 + 24)
    if (fits) {
      expect(Math.abs(cap.x + cap.width - 48 - barRightBefore)).toBeLessThanOrEqual(1)
      expect(Math.abs(cap.y + cap.height - (before.y + before.height))).toBeLessThanOrEqual(1)
      expect(cap.x).toBeGreaterThanOrEqual(wa.x)
      expect(cap.x + cap.width).toBeLessThanOrEqual(wa.x + wa.width)
    }
    await art('recording')
  })
}

const ART8 = join(ROOT, 'test-artifacts/t8-stop-in-place')

/** 元素在屏幕上的矩形：窗口坐标 + 页面内矩形（无边框窗口的内容区原点就是窗口原点） */
async function screenRectOf(hud: Page, sel: string): Promise<Rect> {
  const r = await hud.locator(sel).evaluate((el) => {
    const b = el.getBoundingClientRect()
    return { x: b.x, y: b.y, width: b.width, height: b.height }
  })
  const w = await hudBounds()
  return { x: w.x + r.x, y: w.y + r.y, width: r.width, height: r.height }
}

async function art8(page: Page, name: string): Promise<void> {
  mkdirSync(ART8, { recursive: true })
  for (const scheme of SCHEMES) {
    await page.emulateMedia({ colorScheme: scheme })
    await page.addStyleTag({ content: `html{background:${scheme === 'light' ? '#D4DCE8' : '#2A3140'} !important}` })
    await page.waitForTimeout(300)
    await page.screenshot({ path: join(ART8, `${name}-${scheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: 'light' })
}

test('原位停止：「停止」落在「开始录制」原处，长条右边缘固定，计时宽度不变，其余控件禁用（workArea 1280×713）', async () => {
  test.setTimeout(120000)
  await launch('normal')
  const { wa, fits } = await fakeDisplay(1280, 713)
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await (app as ElectronApplication).evaluate(({ app: a }) => {
    a.emit('activate')
  })
  await expect.poll(async () => (await hudBounds()).height).toBe(52 + 28 + 24)
  await hud.waitForTimeout(400) // 等长条进场动画（带缩放）结束再量尺寸
  const winBefore = await hudBounds()
  const recBefore = await screenRectOf(hud, '#record-btn')
  const barBefore = await screenRectOf(hud, '#hud-card')
  expect(recBefore.width).toBe(104)
  expect(recBefore.height).toBe(36)
  if (fits) {
    expectBottomCenter(winBefore, wa, 48, 24)
    expect(Math.abs(barBefore.x + barBefore.width / 2 - (wa.x + wa.width / 2))).toBeLessThanOrEqual(2) // 录制前水平居中
  }

  // 倒计时：长条留在原位、原样
  await hud.locator('#record-btn').click()
  const cd = await viewPage('countdown')
  await expect(cd.locator('.num')).toHaveText('3')
  await expect(hud.locator('#record-btn')).toBeVisible()
  expect(await hudVisibleNow()).toBe(true)
  const recCountdown = await screenRectOf(hud, '#record-btn')
  expect(Math.abs(recCountdown.x - recBefore.x)).toBeLessThanOrEqual(1)
  expect(Math.abs(recCountdown.y - recBefore.y)).toBeLessThanOrEqual(1)
  await art8(hud, 'countdown-bar')
  await art8(cd, 'countdown-circle')

  // 开录：「停止」与「开始录制」同一屏幕位置
  await expect(hud.locator('#state')).toHaveText('recording', { timeout: 20000 })
  await expect(hud.locator('#stop-btn')).toBeVisible()
  await expect(hud.locator('#stop-btn')).toContainText('停止')
  await expect(hud.locator('#record-btn')).toHaveCount(0)
  await expect.poll(async () => (await hudBounds()).width).toBeGreaterThan(winBefore.width)
  await hud.waitForTimeout(400) // 等「停止」内容与计时区的进场动画结束
  const stopRect = await screenRectOf(hud, '#stop-btn')
  expect(stopRect.width).toBe(104)
  expect(stopRect.height).toBe(36)
  if (fits) {
    expect(Math.abs(stopRect.x - recBefore.x)).toBeLessThanOrEqual(1)
    expect(Math.abs(stopRect.y - recBefore.y)).toBeLessThanOrEqual(1)
    const winRec = await hudBounds()
    expect(Math.abs(winRec.y + winRec.height - (winBefore.y + winBefore.height))).toBeLessThanOrEqual(1)
    expect(winRec.x).toBeGreaterThanOrEqual(wa.x)
    expect(winRec.x + winRec.width).toBeLessThanOrEqual(wa.x + wa.width)
  }
  const barRec = await screenRectOf(hud, '#hud-card')
  expect(barRec.width).toBeGreaterThan(barBefore.width + 80)
  if (fits) expect(Math.abs(barRec.x + barRec.width - (barBefore.x + barBefore.width))).toBeLessThanOrEqual(1) // 右边缘一致

  // 计时 00:42 → 1:02:15：长条宽度、「停止」位置都不变
  const sid = join(tmp, 'rec', 'x')
  await pushState({ state: 'recording', sessionDir: sid, startedAt: Date.now() - 42_000, error: null })
  await expect(hud.locator('#timer')).toHaveText(/^00:4[2-9]$/)
  const w1 = (await screenRectOf(hud, '#hud-card')).width
  const s1 = await screenRectOf(hud, '#stop-btn')
  await art8(hud, 'recording-0042')
  await pushState({ state: 'recording', sessionDir: sid, startedAt: Date.now() - 3_735_000, error: null })
  await expect(hud.locator('#timer')).toHaveText(/^1:02:1[5-9]$/)
  await hud.waitForTimeout(300) // 窗口尺寸如有变化，应在这段时间内报告完
  const w2 = (await screenRectOf(hud, '#hud-card')).width
  const s2 = await screenRectOf(hud, '#stop-btn')
  expect(w2).toBe(w1)
  expect(Math.abs(s2.x - s1.x)).toBeLessThanOrEqual(1)
  await art8(hud, 'recording-10215')

  // 其余控件禁用，且移出 Tab 顺序：只剩「停止」
  await expect(hud.locator('button[aria-label="关闭"]')).toBeDisabled()
  await expect(hud.locator('#source-display')).toBeDisabled()
  await expect(hud.locator('#source-window')).toBeDisabled()
  await expect(hud.locator('#mic-switch')).toBeDisabled()
  expect(await hud.evaluate(() => [...document.querySelectorAll('button:not(:disabled)')].map((b) => b.id))).toEqual(['stop-btn'])

  // 录制中按 Esc：长条仍然可见
  await hud.keyboard.press('Escape')
  await hud.waitForTimeout(300)
  await expect(hud.locator('#hud-card')).toBeVisible()
  expect(await hudVisibleNow()).toBe(true)

  // 停止中：按钮禁用、「停止中」、计时定格
  await pushState({ state: 'stopping', sessionDir: sid, startedAt: Date.now() - 3_735_000, error: null })
  await expect(hud.locator('#stop-btn')).toBeDisabled()
  await expect(hud.locator('#stop-btn')).toContainText('停止中')
  const frozen = await hud.locator('#timer').textContent()
  await hud.waitForTimeout(1500)
  expect(await hud.locator('#timer').textContent()).toBe(frozen)
  expect(Math.abs((await screenRectOf(hud, '#stop-btn')).x - s1.x)).toBeLessThanOrEqual(1)
  await art8(hud, 'stopping')
})

test('倒计时按 Esc：取消倒计时，长条留在原位并恢复可操作，不开始录制', async () => {
  test.setTimeout(60000)
  await launch('normal')
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  const cd = await viewPage('countdown')
  await expect(cd.locator('.num')).toHaveText('3')
  await hud.keyboard.press('Escape')
  await expect.poll(() => cd.isClosed(), { timeout: 5000 }).toBe(true)
  await expect(hud.locator('#record-btn')).toBeEnabled()
  expect(await hudVisibleNow()).toBe(true)
  await hud.waitForTimeout(1500)
  await expect(hud.locator('#state')).toHaveText('idle')
  // 可以再次开始
  await hud.locator('#record-btn').click()
  await expect(hud.locator('#state')).toHaveText('recording', { timeout: 20000 })
})

test('倒计时开始时控制条获得键盘焦点：不用先点长条，Esc 即可取消', { tag: '@focus' }, async () => {
  test.setTimeout(60000)
  await launch('normal')
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  // 模拟「没有键盘焦点」：先让控制条失去焦点，再点开始（点击不会让不激活面板成为键盘窗口）
  await (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))?.blur()
  })
  await hud.locator('#record-btn').dispatchEvent('click')
  const cd = await viewPage('countdown')
  await expect(cd.locator('.num')).toHaveText('3')
  await expect
    .poll(() =>
      (app as ElectronApplication).evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))?.isFocused() ?? false
      )
    )
    .toBe(true)
  await hud.keyboard.press('Escape') // 没有任何点击长条的动作
  await expect.poll(() => cd.isClosed(), { timeout: 5000 }).toBe(true)
  await hud.waitForTimeout(1200)
  await expect(hud.locator('#state')).toHaveText('idle')
  expect(await hudVisibleNow()).toBe(true)
})

test('没有麦克风设备：提示随开关和设备插拔出现、消失（横排、竖排），录制不带 --mic', async () => {
  test.skip(process.platform === 'win32', 'Windows 上没有设备时录制程序报 denied，由单元测试覆盖')
  const noMic = join(tmp, 'no-mic')
  const calls = join(tmp, 'calls.jsonl')
  writeFileSync(noMic, '')
  await launch('normal', { FAKE_RECORDER_NO_MIC_FILE: noMic, FAKE_RECORDER_CALLS_FILE: calls })
  const hud = await viewPage('hud')
  const note = hud.locator('#mic-note')
  const sw = hud.locator('#mic-switch')
  const deviceChange = (): Promise<boolean> => hud.evaluate(() => navigator.mediaDevices.dispatchEvent(new Event('devicechange')))
  await expect(note).toHaveText('未检测到麦克风，本次录制不含麦克风')
  await expect(sw).toBeEnabled()
  await sw.click()
  await expect(note).toHaveCount(0)
  await sw.click()
  await expect(note).toBeVisible()

  // 插上设备：提示消失，设备名出现；再拔掉：提示回来
  rmSync(noMic)
  await deviceChange()
  await expect(note).toHaveCount(0)
  await expect(hud.locator('#mic-name')).toHaveText('测试麦克风')
  writeFileSync(noMic, '')
  await deviceChange()
  await expect(note).toBeVisible()

  // 竖排
  await hud.evaluate(async () => {
    const api = (window as unknown as { api: { hud: { dragStart(): void; dragMove(a: number, b: number, c: number, d: number): void; dragEnd(): Promise<unknown> } } }).api.hud
    api.dragStart()
    api.dragMove(0, 0, window.screen.availWidth - 10, window.screen.availHeight / 2)
    await api.dragEnd()
  })
  await expect(hud.locator('#hud-card')).toHaveClass(/v-right/)
  await expect(note).toHaveCount(1) // 横排的胶囊退场后只剩竖排这一个
  await expect(note).toHaveText('未检测到麦克风，本次录制不含麦克风')
  await sw.click()
  await expect(note).toHaveCount(0)
  await sw.click()

  await hud.locator('#record-btn').click()
  await expect(hud.locator('#stop-btn')).toBeVisible({ timeout: 20000 })
  const record = readFileSync(calls, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[]).find((c) => c[0] === 'record')
  expect(record).toBeDefined()
  expect(record).not.toContain('--mic')
})

test('权限引导：屏幕录制未开 / 辅助功能未开', async () => {
  test.skip(process.platform === 'win32', 'Windows 没有屏幕录制/辅助功能权限，权限窗口只显示麦克风且不拦录制')
  test.setTimeout(60000)
  await launch('no-screen')
  const hud = await viewPage('hud')
  // Playwright 把 aria-disabled 也算禁用，这里直接看 disabled 属性（等来源列表加载完）
  await expect.poll(() => hud.locator('#record-btn').evaluate((el) => (el as HTMLButtonElement).disabled), { timeout: 20000 }).toBe(false)
  // 屏幕录制未开：按钮外观禁用但保留入口，点击打开权限窗口
  await expect(hud.locator('#record-btn')).toHaveAttribute('aria-disabled', 'true')
  const permsPromise = viewPage('permissions')
  await hud.locator('#record-btn').click({ force: true }) // Playwright 把 aria-disabled 当禁用
  const perms = await permsPromise
  await expect(perms.locator('#perm-screen')).toHaveAttribute('data-granted', 'false')
  await expect(perms.locator('#perm-start')).toBeDisabled()
  await expect(perms.locator('.note.danger')).toHaveText('需先开启「屏幕录制」权限')
  await shoot(perms, '09-permissions-screen-missing')

  // 屏幕已开、辅助功能未开、麦克风未决定
  await (app as ElectronApplication).evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('recorder:permissions')
    ipcMain.handle('recorder:permissions', () => ({ screen: true, accessibility: false, microphone: 'notDetermined', micName: '测试麦克风' }))
  })
  await perms.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(perms.locator('#perm-screen')).toHaveAttribute('data-granted', 'true')
  await expect(perms.locator('#perm-accessibility')).toHaveAttribute('data-granted', 'false')
  await expect(perms.locator('#perm-start')).toBeEnabled()
  await expect(perms.locator('.note')).toHaveText('未开启辅助功能时将不自动生成缩放')
  await shoot(perms, '10-permissions-accessibility-missing')
  // 窗口内容高度与窗口一致（不出现滚动条）
  expect(await perms.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0)
})


// 画板截图（1280×713 workArea，浅色 + 深色），供主控对照设计稿
const BOARDS = join(ROOT, 'test-artifacts/t8-hud-toolbar')
async function boardShot(hud: Page, name: string): Promise<void> {
  mkdirSync(BOARDS, { recursive: true })
  for (const scheme of SCHEMES) {
    await hud.emulateMedia({ colorScheme: scheme })
    await hud.addStyleTag({ content: `html{background:${scheme === 'light' ? '#D4DCE8' : '#2A3140'} !important}` })
    await hud.waitForTimeout(350)
    await hud.screenshot({ path: join(BOARDS, `${name}-${scheme}.png`) })
  }
  await hud.emulateMedia({ colorScheme: 'light' })
}

async function setPerms(p: Record<string, unknown>): Promise<void> {
  await (app as ElectronApplication).evaluate(({ ipcMain }, v) => {
    ipcMain.removeHandler('recorder:permissions')
    ipcMain.handle('recorder:permissions', () => v)
  }, p)
}

test('画板截图：1 2 3 4 5 6 9 10（workArea 1280×713）', async () => {
  test.setTimeout(120000)
  await launch('normal')
  await stubSources(4)
  const { wa, fits } = await fakeDisplay(1280, 713)
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await (app as ElectronApplication).evaluate(({ app: a }) => {
    a.emit('activate')
  })
  await expect.poll(async () => (await hudBounds()).height).toBe(52 + 28 + 24)
  if (fits) expectBottomCenter(await hudBounds(), wa, 48, 24)
  await boardShot(hud, '1')

  await hud.locator('#mic-switch').click()
  await expect(hud.locator('#mic-switch')).toHaveAttribute('aria-checked', 'false')
  await boardShot(hud, '2')
  await hud.locator('#mic-switch').click()

  // 3：麦克风未授权
  await setPerms({ screen: true, accessibility: true, microphone: 'denied', micName: '测试麦克风' })
  await hud.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(hud.locator('#mic-note')).toBeVisible()
  await expect(hud.locator('#mic-switch')).toBeDisabled()
  await expect(hud.locator('#record-btn')).toBeEnabled()
  await boardShot(hud, '3')
  await setPerms({ screen: true, accessibility: true, microphone: 'granted', micName: '测试麦克风' })
  await hud.waitForTimeout(500)
  await hud.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(hud.locator('#mic-note')).toHaveCount(0)

  // 4：4 个窗口
  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(4)
  await expect.poll(() => hud.evaluate(() => window.innerWidth)).toBe(724 + 96)
  if (fits) expectBottomCenter(await hudBounds(), wa, 48, 24)
  await boardShot(hud, '4')

  // 5：9 个窗口，纵向滚动
  await stubSources(9)
  await hud.reload()
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(9)
  await expect.poll(async () => (await hudBounds()).height).toBe(226 + 10 + 52 + 28 + 24) // 面板含 1px 描边：224 + 2
  const scroll = hud.locator('[role="listbox"]')
  expect(await scroll.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true)
  if (fits) expectBottomCenter(await hudBounds(), wa, 48, 24)
  await boardShot(hud, '5')

  // 6：读不到窗口列表，开始录制真禁用
  await stubSources(0, true)
  await hud.reload()
  await hud.locator('#source-window').click({ force: true }) // 降级时带 aria-disabled，Playwright 视为禁用
  await expect(hud.locator('#window-list-unavailable')).toHaveText('暂时无法读取窗口列表')
  await expect(hud.locator('#record-btn')).toBeDisabled()
  await boardShot(hud, '6')

  // 9：录制中长条（00:42、1:02:15、停止中）
  await hud.reload()
  await hud.locator('#source-display').click()
  await pushState({ state: 'recording', sessionDir: join(tmp, 'rec', 'x'), startedAt: Date.now() - 42_000, error: null })
  await expect(hud.locator('#timer')).toHaveText(/^00:4[2-9]$/)
  await boardShot(hud, '9')
  await pushState({ state: 'recording', sessionDir: join(tmp, 'rec', 'x'), startedAt: Date.now() - 3_735_000, error: null })
  await expect(hud.locator('#timer')).toHaveText(/^1:02:1[5-9]$/)
  await boardShot(hud, '9-hour')
  await pushState({ state: 'stopping', sessionDir: join(tmp, 'rec', 'x'), startedAt: Date.now() - 42_000, error: null })
  await expect(hud.locator('#stop-btn')).toBeDisabled()
  await expect(hud.locator('#stop-btn')).toContainText('停止中')
  await boardShot(hud, '9-stopping')

  // 10：两种出错卡
  await pushState({ state: 'error', sessionDir: null, startedAt: null, error: '-3805' })
  await expect(hud.locator('#error-retry')).toBeVisible()
  if (fits) expectBottomCenter(await hudBounds(), wa, 48, 24)
  await boardShot(hud, '10-start-failed')
  await pushState({ state: 'error', sessionDir: join(tmp, 'rec', 'x'), startedAt: null, error: 'window closed' })
  await expect(hud.locator('#error-open-saved')).toBeVisible()
  await boardShot(hud, '10-interrupted')
})

test('画板截图：7 屏幕录制权限缺失', async () => {
  test.skip(process.platform === 'win32', 'Windows 没有屏幕录制权限，不存在该状态')
  test.setTimeout(60000)
  await launch('no-screen')
  const hud = await viewPage('hud')
  await expect.poll(() => hud.locator('#record-btn').evaluate((el) => (el as HTMLButtonElement).disabled), { timeout: 20000 }).toBe(false)
  await expect(hud.locator('#record-btn')).toHaveAttribute('aria-disabled', 'true')
  await boardShot(hud, '7')
})

test('透明窗口：body 背景透明，窗口四角无底色（浅色 + 深色）', async () => {
  test.setTimeout(60000)
  await launch('normal')
  await stubSources()
  const hud = await viewPage('hud')
  await hud.reload()
  await expect(hud.locator('#hud-card')).toBeVisible()
  const bodyBg = (): Promise<string> => hud.evaluate(() => getComputedStyle(document.body).backgroundColor)
  for (const scheme of SCHEMES) {
    await hud.emulateMedia({ colorScheme: scheme })
    await hud.waitForTimeout(350)
    expect(await bodyBg()).toBe('rgba(0, 0, 0, 0)')
    const shot = await (app as ElectronApplication).evaluate(async ({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
      if (!w) return null
      const img = await w.webContents.capturePage()
      const { width, height } = img.getSize()
      return { width, height, data: img.toBitmap().toString('base64') }
    })
    expect(shot).not.toBeNull()
    const { width, height, data } = shot as { width: number; height: number; data: string }
    const buf = Buffer.from(data, 'base64')
    const m = 4
    for (const [x, y] of [[m, m], [width - 1 - m, m], [m, height - 1 - m], [width - 1 - m, height - 1 - m]]) {
      expect(buf[(y * width + x) * 4 + 3], `${scheme} 角 ${x},${y} alpha`).toBe(0)
    }
  }
  // 倒计时视图同样不得有 body 背景
  await hud.goto(hud.url().replace('view=hud', 'view=countdown'))
  await hud.waitForSelector('body', { state: 'attached' })
  expect(await bodyBg()).toBe('rgba(0, 0, 0, 0)')
})
