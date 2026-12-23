import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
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
      // 测试结束关闭 App 时，编辑器的「保存 / 删除」对话框直接选保存（用例可覆盖）
      SCREENRECORDING_TEST_CLOSE_CHOICE: 'save',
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
  // 新录制不自动写 project.json；⌘S 后才有
  expect(existsSync(join(dirs[0], 'project.json'))).toBe(false)
  await editor.locator('body').click({ position: { x: 5, y: 5 } })
  await editor.keyboard.press(process.platform === 'darwin' ? 'Meta+S' : 'Control+S')
  await expect.poll(() => existsSync(join(dirs[0], 'project.json')), { timeout: 5000 }).toBe(true)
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

const hudBounds = (): Promise<{ x: number; y: number; width: number; height: number }> =>
  (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))
    return (w as Electron.BrowserWindow).getBounds()
  })

test('拖动控制条：空白处可拖、按钮不误触；录制中右边缘与「停止」位置保持；隐藏后再显示回到默认位置', async () => {
  test.setTimeout(60000)
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400)
  const home = await hudBounds()

  // 按钮上按下拖动：窗口不动
  const rec = (await hud.locator('#record-btn').boundingBox()) as { x: number; y: number; width: number; height: number }
  await hud.mouse.move(rec.x + 10, rec.y + 10)
  await hud.mouse.down()
  await hud.mouse.move(rec.x - 90, rec.y - 90, { steps: 4 })
  await hud.mouse.up()
  await hud.waitForTimeout(200)
  expect(await hudBounds()).toEqual(home)

  // 空白处（长条左内边距）拖动：窗口跟着动，位置被夹在 workArea 内
  const bar = (await hud.locator('#hud-card').boundingBox()) as { x: number; y: number; width: number; height: number }
  await hud.mouse.move(bar.x + 3, bar.y + 26)
  await hud.mouse.down()
  await hud.mouse.move(bar.x + 3 - 120, bar.y + 26 - 80, { steps: 6 })
  await hud.mouse.up()
  // 合成鼠标事件的 screenX 不是真实屏幕坐标（位移被放大，贴边判定也不可信）：这里只验证「空白处按下能拖动窗口」
  await expect.poll(async () => JSON.stringify(await hudBounds()) !== JSON.stringify(home)).toBe(true)
  const wa = await (app as ElectronApplication).evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
  const dropped = await hudBounds()
  expect(dropped.x).toBeGreaterThanOrEqual(wa.x)
  expect(dropped.y).toBeGreaterThanOrEqual(wa.y)

  // 再用钩子精确放一次（指针在屏幕中央 → 横排），落在不会被夹取的位置
  await hudDrag(hud, 'start')
  await hudDrag(hud, 'move', 0, 0, wa.x + wa.width / 2, wa.y + wa.height / 2)
  await hudDrag(hud, 'move', 300, -20)
  await hudDrag(hud, 'end')
  await expect.poll(async () => (await hudBounds()).x).toBeGreaterThanOrEqual(300)
  await expect.poll(() => hud.locator('#hud-card').evaluate((el) => Math.round(el.getBoundingClientRect().height)), { timeout: 5000 }).toBe(52)
  await hud.waitForTimeout(400)

  // 录制前后：右边缘（「停止」与「开始录制」同一位置）保持
  const barRight = async (): Promise<number> => {
    const r = await hud.locator('#hud-card').evaluate((el) => el.getBoundingClientRect().right)
    return (await hudBounds()).x + r
  }
  const rightBefore = await barRight()
  const bottomBefore = (await hudBounds()).y + (await hudBounds()).height
  await recordAndWait(hud)
  await expect(hud.locator('#stop-btn')).toBeVisible()
  await hud.waitForTimeout(400)
  expect(Math.abs((await barRight()) - rightBefore)).toBeLessThanOrEqual(1)
  expect((await hudBounds()).y + (await hudBounds()).height).toBe(bottomBefore)

  // 停止 → HUD 隐藏；再显示（activate）回到默认位置
  const editorPromise = viewPage('editor')
  await hud.locator('#stop-btn').click()
  await editorPromise
  await expect.poll(hudVisible).toBe(false)
  await (app as ElectronApplication).evaluate(({ app: a }) => {
    a.emit('activate')
  })
  await expect.poll(hudVisible).toBe(true)
  await expect.poll(async () => (await hudBounds()).x, { timeout: 5000 }).toBe(home.x)
  expect(Math.abs((await hudBounds()).y - home.y)).toBeLessThanOrEqual(2) // workArea 高度在启动后可能差 1px
})

test('拖到最左边再开始录制：「停止」与「开始录制」屏幕位置一致（1px 内）', async () => {
  test.setTimeout(60000)
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400)
  await hud.evaluate(() => {
    const api = (window as unknown as { api: { hud: { dragStart(): void; dragMove(x: number, y: number): void; dragEnd(): Promise<unknown> } } }).api
    api.hud.dragStart()
    api.hud.dragMove(-9000, 0)
    return api.hud.dragEnd()
  })
  await hud.waitForTimeout(300)
  const btnRight = async (sel: string): Promise<number> => {
    const r = await hud.locator(sel).evaluate((el) => el.getBoundingClientRect().right)
    return (await hudBounds()).x + r
  }
  const before = await btnRight('#record-btn')
  await recordAndWait(hud)
  await hud.waitForTimeout(500)
  expect(Math.abs((await btnRight('#stop-btn')) - before)).toBeLessThanOrEqual(1)
  const b = await hudBounds()
  const wa = await (app as ElectronApplication).evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)
  expect(b.x).toBeGreaterThanOrEqual(wa.x)
  const editorPromise = viewPage('editor')
  await hud.locator('#stop-btn').click()
  await editorPromise
})

test('拖动结果：拖到靠左边缘时给出 left 与距离（竖排预留）', async () => {
  test.setTimeout(40000)
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400)
  const r = await hud.evaluate(async () => {
    const api = (window as unknown as { api: { hud: { dragStart(): void; dragMove(x: number, y: number): void; dragEnd(): Promise<{ edge: string; distance: number }> } } }).api
    api.hud.dragStart()
    api.hud.dragMove(-5000, 0)
    return api.hud.dragEnd()
  })
  expect(r.edge).toBe('left')
  expect(r.distance).toBeGreaterThanOrEqual(0)
  expect(r.distance).toBeLessThanOrEqual(64)
})

/** 钩子：开始拖动 / 移动（可带指针屏幕坐标）/ 结束，与真实拖动走同一套 IPC。 */
async function hudDrag(hud: Page, step: 'start' | 'end'): Promise<{ edge: string; distance: number; orientation?: string } | undefined>
async function hudDrag(hud: Page, step: 'move', dx: number, dy: number, px?: number, py?: number): Promise<undefined>
async function hudDrag(hud: Page, step: 'start' | 'move' | 'end', dx = 0, dy = 0, px?: number, py?: number): Promise<unknown> {
  return hud.evaluate(
    async ([st, a, b, c, d]) => {
      const api = (
        window as unknown as {
          api: { hud: { dragStart(): void; dragMove(x: number, y: number, px?: number, py?: number): void; dragEnd(): Promise<unknown> } }
        }
      ).api
      if (st === 'start') api.hud.dragStart()
      else if (st === 'move') api.hud.dragMove(a as number, b as number, (c ?? undefined) as number | undefined, (d ?? undefined) as number | undefined)
      else return api.hud.dragEnd()
      return undefined
    },
    [step, dx, dy, px ?? null, py ?? null] as const
  )
}

const primaryWorkArea = (): Promise<{ x: number; y: number; width: number; height: number }> =>
  (app as ElectronApplication).evaluate(({ screen }) => screen.getPrimaryDisplay().workArea)

const VERTICAL_SHOTS = join(__dirname, '../../test-artifacts/hud-vertical')
async function verticalShot(hud: Page, name: string): Promise<void> {
  mkdirSync(VERTICAL_SHOTS, { recursive: true })
  for (const scheme of ['light', 'dark'] as const) {
    await hud.emulateMedia({ colorScheme: scheme })
    await hud.addStyleTag({ content: `html{background:${scheme === 'light' ? '#D4DCE8' : '#2A3140'} !important}` })
    await hud.waitForTimeout(400)
    await hud.screenshot({ path: join(VERTICAL_SHOTS, `${name}-${scheme}.png`) })
  }
  await hud.emulateMedia({ colorScheme: 'light' })
}

type Box = { x: number; y: number; width: number; height: number }
const box = async (hud: Page, sel: string): Promise<Box> => (await hud.locator(sel).boundingBox()) as Box
/** 元素的屏幕矩形（窗口位置 + 元素在窗口内的位置） */
async function screenBox(hud: Page, sel: string): Promise<Box> {
  const b = await box(hud, sel)
  const w = await hudBounds()
  return { x: w.x + b.x, y: w.y + b.y, width: b.width, height: b.height }
}

test('竖排：拖到右边变竖排（纵向排列、贴边 16、跟随指针 Y）→ 拖离边缘切回横排（迟滞）→ 再贴边录制，「停止」与「开始录制」重合 → 停止后再显示回到横排默认位置', async () => {
  test.setTimeout(90000)
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400)
  const home = await hudBounds()
  const wa = await primaryWorkArea()
  const right = wa.x + wa.width
  const py = wa.y + Math.round(wa.height / 2)

  // 指针离右边 30：竖排
  await hudDrag(hud, 'start')
  await hudDrag(hud, 'move', 200, -100, right - 30, py)
  await expect.poll(async () => (await box(hud, '#hud-card')).width, { timeout: 5000 }).toBe(80)
  await hud.waitForTimeout(400)
  const bar = await screenBox(hud, '#hud-card')
  expect(Math.round(bar.height)).toBe(323)
  expect(Math.abs(right - 16 - (bar.x + bar.width))).toBeLessThanOrEqual(1) // 外边缘离屏幕边 16
  expect(Math.abs(bar.y + bar.height / 2 - py)).toBeLessThanOrEqual(2) // 纵向中心跟随指针
  const win = await hudBounds()
  expect(win.x + win.width).toBe(right) // 窗口紧贴屏幕边
  // 元素按纵向排列、水平居中对齐
  const ids = ['.close', '#source-display', '#source-window', '#mic-switch', '#record-btn']
  const boxes = await Promise.all(ids.map((id) => box(hud, id)))
  for (let i = 1; i < boxes.length; i++) expect(boxes[i].y).toBeGreaterThan(boxes[i - 1].y)
  const cx = boxes.map((b) => b.x + b.width / 2)
  expect(Math.max(...cx) - Math.min(...cx)).toBeLessThanOrEqual(2)
  const modeBox = await box(hud, '#source-display')
  expect([Math.round(modeBox.width), Math.round(modeBox.height)]).toEqual([64, 52])
  await expect(hud.locator('#source-display')).toContainText('整个屏幕') // 图标加短字
  await verticalShot(hud, 'vertical-idle-right')

  // 内侧悬停提示：麦克风设备名（延迟 180ms 出现，朝屏幕内侧）
  await hud.locator('#mic-switch').hover()
  await expect.poll(() => hud.locator('#mic-name').evaluate((el) => getComputedStyle(el).opacity), { timeout: 3000 }).toBe('1')
  const tip = await box(hud, '#mic-name')
  expect(tip.x + tip.width).toBeLessThanOrEqual(bar.x - win.x + 1) // 在长条左侧（内侧）
  await expect(hud.locator('#mic-name')).toHaveText('测试麦克风')
  await verticalShot(hud, 'vertical-mic-tooltip')
  await hud.mouse.move(2, 2)

  // 选择窗口抽屉：朝屏幕内侧（贴右向左），与长条相距 10
  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(1)
  await hud.waitForTimeout(400)
  const barBox = await box(hud, '#hud-card')
  const drawer = await box(hud, '[aria-label="选择应用窗口"]')
  expect(drawer.x + drawer.width).toBeLessThan(barBox.x)
  expect(Math.abs(barBox.x - (drawer.x + drawer.width) - 10)).toBeLessThanOrEqual(1)
  expect(Math.round(drawer.width)).toBe(368)
  expect((await screenBox(hud, '#hud-card')).y).toBeCloseTo(bar.y, 0) // 展开抽屉时长条不动
  await verticalShot(hud, 'vertical-window-drawer')
  await hud.locator('[data-window-id="42"]').click() // 选定后抽屉收起
  await expect(hud.locator('[data-window-id]')).toHaveCount(0)
  await hud.locator('#source-display').click()

  // 指针移到离右边 100（≤120）：仍竖排；> 120：切回横排；之后回到 100（> 64）：仍横排
  await hudDrag(hud, 'move', 100, -100, right - 100, py)
  await hud.waitForTimeout(200)
  expect(Math.round((await box(hud, '#hud-card')).width)).toBe(80)
  await hudDrag(hud, 'move', 100, -100, right - 130, py)
  await expect.poll(async () => Math.round((await box(hud, '#hud-card')).height), { timeout: 5000 }).toBe(52)
  const horiz = await screenBox(hud, '#hud-card')
  // 横排跟随指针：指针在长条范围内（长条宽 > 2×130，被夹在 workArea 右边内，所以不是正中）
  expect(horiz.x).toBeLessThanOrEqual(right - 130)
  expect(horiz.x + horiz.width).toBeGreaterThanOrEqual(right - 130)
  expect(horiz.x + horiz.width).toBeLessThanOrEqual(right)
  await hudDrag(hud, 'move', 100, -100, right - 100, py)
  await hud.waitForTimeout(300)
  expect(Math.round((await box(hud, '#hud-card')).height)).toBe(52)

  // 贴左：竖排在左边
  await hudDrag(hud, 'move', 0, 0, wa.x + 20, py)
  await expect.poll(async () => Math.round((await box(hud, '#hud-card')).width), { timeout: 5000 }).toBe(80)
  await hud.waitForTimeout(400)
  expect((await hudBounds()).x).toBe(wa.x)
  expect(Math.abs((await screenBox(hud, '#hud-card')).x - (wa.x + 16))).toBeLessThanOrEqual(1)
  await verticalShot(hud, 'vertical-idle-left')

  // 回右边松手；竖排下开始录制：「停止」与「开始录制」重合，底边固定、向上延展，计时在「停止」正上方
  await hudDrag(hud, 'move', 0, 0, right - 20, py)
  await expect.poll(async () => (await hudBounds()).x + (await hudBounds()).width, { timeout: 5000 }).toBe(right)
  await hud.waitForTimeout(400)
  const end = (await hudDrag(hud, 'end')) as { edge: string; orientation?: string }
  expect(end.orientation).toBe('vertical-right')
  expect(end.edge).toBe('right')
  const recBox = await screenBox(hud, '#record-btn')
  const barBefore = await screenBox(hud, '#hud-card')
  await recordAndWait(hud)
  await expect(hud.locator('#stop-btn')).toBeVisible()
  await hud.waitForTimeout(500)
  const stopBox = await screenBox(hud, '#stop-btn')
  for (const k of ['x', 'y', 'width', 'height'] as const) expect(Math.abs(stopBox[k] - recBox[k])).toBeLessThanOrEqual(1)
  const barAfter = await screenBox(hud, '#hud-card')
  expect(Math.round(barAfter.height)).toBe(367)
  expect(Math.abs(barAfter.y + barAfter.height - (barBefore.y + barBefore.height))).toBeLessThanOrEqual(1) // 底边固定
  const timer = await screenBox(hud, '#timer')
  expect(timer.y + timer.height).toBeLessThanOrEqual(stopBox.y) // 计时在「停止」正上方
  expect(Math.abs(timer.x + timer.width / 2 - (stopBox.x + stopBox.width / 2))).toBeLessThanOrEqual(2)
  await verticalShot(hud, 'vertical-recording')

  // 停止 → 编辑器打开、HUD 隐藏；再显示回到横排默认位置
  const editorPromise = viewPage('editor')
  await hud.locator('#stop-btn').click()
  await editorPromise
  await expect.poll(hudVisible).toBe(false)
  await (app as ElectronApplication).evaluate(({ app: a }) => {
    a.emit('activate')
  })
  await expect.poll(hudVisible).toBe(true)
  await expect.poll(async () => Math.round((await box(hud, '#hud-card')).height), { timeout: 5000 }).toBe(52)
  await expect.poll(async () => (await hudBounds()).x, { timeout: 5000 }).toBe(home.x)
  expect(Math.abs((await hudBounds()).y - home.y)).toBeLessThanOrEqual(2)
})

test('竖排：靠上时展开抽屉，抽屉被夹进工作区而长条不动；出错卡在原边内侧展开', async () => {
  test.setTimeout(60000)
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400)
  const wa = await primaryWorkArea()
  await hudDrag(hud, 'start')
  await hudDrag(hud, 'move', 0, 0, wa.x + 20, wa.y - 200) // 指针在屏幕上方之外：长条夹在 workArea 顶部 16px 内
  await expect.poll(async () => Math.round((await box(hud, '#hud-card')).width), { timeout: 5000 }).toBe(80)
  await hud.waitForTimeout(400)
  await hudDrag(hud, 'end')
  const top = await screenBox(hud, '#hud-card')
  expect(Math.abs(top.y - (wa.y + 16))).toBeLessThanOrEqual(1)
  await hud.locator('#source-window').click()
  await expect(hud.locator('[data-window-id]')).toHaveCount(1)
  await hud.waitForTimeout(500)
  const open = await screenBox(hud, '#hud-card')
  expect(Math.abs(open.y - top.y)).toBeLessThanOrEqual(1) // 长条不动
  const win = await hudBounds()
  expect(win.y).toBeGreaterThanOrEqual(wa.y) // 窗口不伸进菜单栏
  const drawer = await screenBox(hud, '[aria-label="选择应用窗口"]')
  expect(drawer.y).toBeGreaterThanOrEqual(wa.y + 16 - 1) // 抽屉也不钻进菜单栏
})

test('竖排：录制出错时出错卡在原边内侧展开（贴边 16、纵向居中于长条），重试后回到竖排长条', async () => {
  test.setTimeout(60000)
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'crash' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400)
  const wa = await primaryWorkArea()
  const right = wa.x + wa.width
  const py = wa.y + Math.round(wa.height / 2)
  await hudDrag(hud, 'start')
  await hudDrag(hud, 'move', 0, 0, right - 20, py)
  await expect.poll(async () => Math.round((await box(hud, '#hud-card')).width), { timeout: 5000 }).toBe(80)
  await hudDrag(hud, 'end')
  await hud.waitForTimeout(300)
  const barBefore = await screenBox(hud, '#hud-card')
  await hud.locator('#record-btn').click()
  await expect(hud.locator('[role="alert"]')).toBeVisible({ timeout: 30000 })
  await hud.waitForTimeout(500)
  const card = await screenBox(hud, '[role="alert"]')
  expect(Math.round(card.width)).toBe(440)
  expect(Math.abs(right - 16 - (card.x + card.width))).toBeLessThanOrEqual(1)
  // 以出错前长条（录制中已加高 44，底边固定）的纵向中心为中心
  const cardCenter = card.y + card.height / 2
  const diffs = [323, 367].map((h) => Math.abs(cardCenter - (barBefore.y + barBefore.height - h / 2)))
  expect(Math.min(...diffs)).toBeLessThanOrEqual(2)
  await verticalShot(hud, 'vertical-error')
  await hud.locator('#error-retry').click()
  await expect(hud.locator('#hud-card')).toBeVisible()
  await hud.waitForTimeout(500)
  const barAfter = await screenBox(hud, '#hud-card')
  expect(Math.abs(barAfter.y - barBefore.y)).toBeLessThanOrEqual(1)
  expect(Math.abs(barAfter.x - barBefore.x)).toBeLessThanOrEqual(1)
})

test('吸附：横排松手时水平离中心 ≤ 80 且底边离 workArea 底 ≤ 48 → 回默认位置；否则停在原处', async () => {
  test.setTimeout(40000)
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.waitForTimeout(400)
  // 工作区固定下来：并行用例的应用进出程序坞会让图标缩放，workArea 高度中途差 1px（默认位置跟着差 1px）
  await (app as ElectronApplication).evaluate(({ screen, app: a }) => {
    const real = screen.getPrimaryDisplay()
    const d = { ...real, id: real.id, workArea: { ...real.workArea, height: real.workArea.height - 16 } } as Electron.Display
    const s = screen as unknown as Record<string, unknown>
    s.getDisplayNearestPoint = () => d
    s.getDisplayMatching = () => d
    s.getAllDisplays = () => [d]
    a.emit('activate') // 按固定的工作区重新摆放
  })
  await hud.waitForTimeout(200)
  const home = await hudBounds()
  // 偏右 60、上移 20（底边离 workArea 底 44）：吸附
  await hudDrag(hud, 'start')
  await hudDrag(hud, 'move', 60, -20)
  await hudDrag(hud, 'end')
  await hud.waitForTimeout(200)
  expect(await hudBounds()).toEqual(home)
  // 偏右 120：不吸附
  await hudDrag(hud, 'start')
  await hudDrag(hud, 'move', 120, 0)
  await hudDrag(hud, 'end')
  await hud.waitForTimeout(200)
  expect((await hudBounds()).x).toBe(home.x + 120)
  // 回到中间但上移 100（底边离底 124）：不吸附
  await hudDrag(hud, 'start')
  await hudDrag(hud, 'move', -120, -100)
  await hudDrag(hud, 'end')
  await hud.waitForTimeout(200)
  expect((await hudBounds()).y).toBe(home.y - 100)
})

/** 假录制一次并停止，返回自动打开的编辑器页面和会话目录。 */
async function recordOnce(): Promise<{ editor: Page; dir: string }> {
  const hud = await viewPage('hud')
  await recordAndWait(hud)
  const editorPromise = viewPage('editor')
  await hud.locator('#stop-btn').click()
  const editor = await editorPromise
  await expect(editor.locator('#preview-canvas')).toBeVisible({ timeout: 20000 })
  const dirs = await sessionDirs()
  expect(dirs).toHaveLength(1)
  return { editor, dir: dirs[0] }
}

const editorWindowCount = (): Promise<number> =>
  (app as ElectronApplication).evaluate(
    ({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed() && w.webContents.getURL().includes('view=editor')).length
  )
const closeEditors = (): Promise<void> =>
  (app as ElectronApplication).evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents.getURL().includes('view=editor')) w.close()
  })

for (const choice of ['delete', 'save', 'cancel'] as const) {
  test(`关闭新录制的编辑器：选「${choice}」`, async () => {
    test.setTimeout(60000)
    await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal', SCREENRECORDING_TEST_CLOSE_CHOICE: choice })
    const { dir } = await recordOnce()
    await closeEditors()
    if (choice === 'cancel') {
      await new Promise((r) => setTimeout(r, 800))
      expect(await editorWindowCount()).toBe(1)
      expect(existsSync(dir)).toBe(true)
      expect(existsSync(join(dir, 'project.json'))).toBe(false)
      // 收尾：把选择改成保存，App 才能正常退出
      await (app as ElectronApplication).evaluate(() => {
        process.env['SCREENRECORDING_TEST_CLOSE_CHOICE'] = 'save'
      })
    } else {
      await expect.poll(editorWindowCount, { timeout: 10000 }).toBe(0)
      if (choice === 'save') expect(existsSync(join(dir, 'project.json'))).toBe(true)
      else await expect.poll(() => existsSync(dir), { timeout: 10000 }).toBe(false) // 已移到废纸篓
    }
  })
}

test('新录制导出成功后关闭：不再询问删除；未改动直接关闭', async () => {
  test.setTimeout(60000)
  // 选 cancel：若还会询问，窗口就关不掉
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_MODE: 'normal', SCREENRECORDING_TEST_CLOSE_CHOICE: 'cancel' })
  const { editor } = await recordOnce()
  await editor.evaluate(() => (window as unknown as { __editorTest: { store: { markExported(): void } } }).__editorTest.store.markExported())
  await closeEditors()
  await expect.poll(editorWindowCount, { timeout: 10000 }).toBe(0)
})

test('已有录制（出错后打开）：改动后关闭，选「不保存」不落盘，选「保存」落盘', async () => {
  test.setTimeout(90000)
  for (const choice of ['discard', 'save'] as const) {
    await launch({
      SCREENRECORDING_RECORDER_BIN: FAKE,
      FAKE_RECORDER_MODE: 'error-stop',
      FAKE_RECORDER_ERROR_AFTER_MS: '2000',
      SCREENRECORDING_TEST_CLOSE_CHOICE: choice
    })
    const hud = await viewPage('hud')
    await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
    await hud.locator('#record-btn').click()
    await expect(hud.locator('#error-open-saved')).toBeVisible({ timeout: 20000 })
    const editorPromise = viewPage('editor')
    await hud.locator('#error-open-saved').click()
    const editor = await editorPromise
    await expect(editor.locator('#preview-canvas')).toBeVisible({ timeout: 20000 })
    const dir = (await sessionDirs())[0]
    await editor.evaluate(() => {
      const s = (window as unknown as { __editorTest: { store: { setCursor(p: { size: number }): void } } }).__editorTest.store
      s.setCursor({ size: 2 })
    })
    await closeEditors()
    await expect.poll(editorWindowCount, { timeout: 10000 }).toBe(0)
    expect(existsSync(dir)).toBe(true) // 非新录制：绝不删除
    expect(existsSync(join(dir, 'project.json'))).toBe(choice === 'save')
    await app?.close().catch(() => undefined)
    app = null
    rmSync(tmp, { recursive: true, force: true })
    tmp = mkdtempSync(join(tmpdir(), 'sr-flow-'))
  }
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

test('控制条显示后别的窗口获得焦点：控制条仍可见', { tag: '@focus' }, async () => {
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

for (const entry of ['控制条', '菜单'] as const) {
  test(`辅助功能未授权（从${entry}开始）：先出权限窗口，点其中的开始录制后正常录制`, async () => {
    test.skip(process.platform !== 'darwin', 'Windows 没有辅助功能权限：录制不会被拦下')
    test.setTimeout(60000)
    await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_ACCESSIBILITY: 'denied' })
    const hud = await viewPage('hud')
    await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
    const permsPromise = viewPage('permissions')
    if (entry === '控制条') await hud.locator('#record-btn').click()
    else
      await (app as ElectronApplication).evaluate(() => {
        ;(globalThis as unknown as { __testApp: { handlers: { onStartRecording(): void } } }).__testApp.handlers.onStartRecording()
      })
    const perms = await permsPromise
    await expect(perms.locator('#perm-accessibility')).toHaveAttribute('data-granted', 'false')
    await expect(perms.locator('#perm-accessibility-hint')).toHaveText('如果系统设置里已经打开，请先删除 ScreenRecording，再重新添加。')
    // 被拦下时控制条停在录制前的状态，没有开始任何录制
    await expect(hud.locator('#state')).toHaveText('idle')
    await expect(hud.locator('#record-btn')).toBeEnabled()
    expect(await hudVisible()).toBe(true)
    expect(await sessionDirs()).toHaveLength(0)

    await perms.locator('#perm-start').click()
    await expect(hud.locator('#state')).toHaveText('recording', { timeout: 20000 })
    const editorPromise = viewPage('editor')
    await hud.locator('#stop-btn').click()
    await editorPromise
    expect(await sessionDirs()).toHaveLength(1)
  })
}

test('权限窗口（辅助功能未开启）：中英文 × 浅色深色，内容不裁切', async () => {
  test.skip(process.platform !== 'darwin', 'Windows 的权限窗口只有麦克风一行')
  test.setTimeout(60000)
  const shots = join(__dirname, '../../test-results/accessibility')
  mkdirSync(shots, { recursive: true })
  await launch({ SCREENRECORDING_RECORDER_BIN: FAKE, FAKE_RECORDER_ACCESSIBILITY: 'denied', FAKE_RECORDER_MIC: 'notDetermined' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  const perms = await viewPage('permissions')
  await expect(perms.locator('#perm-accessibility-hint')).toBeVisible()
  for (const lang of ['zh', 'en'] as const) {
    await perms.evaluate((l) => (window as unknown as { api: { lang: { set(v: string): Promise<unknown> } } }).api.lang.set(l), lang)
    await expect(perms.locator('h1')).toHaveText(lang === 'zh' ? '开启系统权限' : 'Allow system permissions')
    for (const theme of ['light', 'dark'] as const) {
      await (app as ElectronApplication).evaluate(({ nativeTheme }, value) => {
        nativeTheme.themeSource = value
      }, theme)
      await perms.emulateMedia({ colorScheme: theme })
      await perms.waitForTimeout(400)
      expect(await perms.evaluate(() => document.documentElement.scrollHeight - innerHeight)).toBeLessThanOrEqual(0)
      expect(await perms.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
      await perms.screenshot({ path: join(shots, `permissions-${lang}-${theme}.png`) })
    }
  }
})

test('真实录制：录主显示器约 3 秒，HUD 不在画面里', { tag: '@focus' }, async () => {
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

test('真实录制：App 在前台开始录制后切到 TextEdit 打字，插入点采样齐全', { tag: '@focus' }, async () => {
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
