import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData } from './userData'

const PAGE = join(__dirname, '../../out/renderer/index.html')
const PRELOAD = join(__dirname, '../../out/preload/index.js')
const MAIN = join(__dirname, '../../out/main/index.js')
const FIXTURE = join(__dirname, '../fixtures/rec-synthetic')
// 截图放在 test-results 之外，避免被后续 playwright 运行清空
const RESULTS = join(__dirname, '../../test-artifacts/t6b')

let app: ElectronApplication
let tmp: string
let counter = 0

interface ZoomLite {
  id: string
  start: number
  end: number
  scale: number
  origin: string
}
interface ProjectLite {
  trim: { start: number; end: number }
  zooms: ZoomLite[]
}
interface StoreLite {
  project: ProjectLite & { zooms: (ZoomLite & { focus: string })[] }
  meta: { durationSec?: number }
  currentTime: number
  selectedZoomId: string | null
  duration: number
  trim: { start: number; end: number }
  seek(t: number): Promise<void>
  selectZoom(id: string | null): void
  save(): Promise<void>
}
type Win = { page: Page; id: number }

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-timeline-'))
  mkdirSync(join(tmp, 'rec'), { recursive: true })
  mkdirSync(RESULTS, { recursive: true })
  app = await electron.launch({
    args: [MAIN, ...isolatedUserData()],
    env: {
      ...process.env,
      ...isolatedLogEnv(),
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      SCREENRECORDING_MEDIA_ROOTS: join(tmp, 'rec')
    }
  })
  await app.firstWindow()
})

test.afterEach(async () => {
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) {
      if (!w.isDestroyed() && !w.webContents.isDestroyed() && w.webContents.getURL().includes('view=editor')) w.destroy()
    }
  })
})

test.afterAll(async () => {
  await app?.close()
  rmSync(tmp, { recursive: true, force: true })
})

function newSession(): string {
  const dir = join(tmp, 'rec', `session-${++counter}`)
  cpSync(FIXTURE, dir, { recursive: true })
  return dir
}

async function openEditor(dir: string, w: number, h: number): Promise<Win> {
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
      // 窗口不接收真实鼠标（测试在用户屏幕上跑，真实指针会插进拖动事件）；Playwright 的合成鼠标事件不受影响
      win.setIgnoreMouseEvents(true)
      win.focus()
      void win.loadURL(`file://${a.page}?view=editor&dir=${encodeURIComponent(a.dir)}`)
      return win.id
    },
    { w, h, preload: PRELOAD, page: PAGE, dir }
  )
  const page = await pagePromise
  page.on('pageerror', (e) => process.stderr.write(`[editor pageerror] ${e.message}\n`))
  await expect(page.locator('#preview-canvas')).toBeVisible({ timeout: 10000 })
  return { page, id }
}

async function resizeWindow(win: Win, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, a) => BrowserWindow.fromId(a.id)?.setContentSize(a.w, a.h), { id: win.id, w, h })
  await win.page.waitForTimeout(600)
}

async function setTheme(win: Win, theme: 'light' | 'dark'): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t
  }, theme)
  await win.page.emulateMedia({ colorScheme: theme })
}

const store = <T>(page: Page, fn: (s: StoreLite) => T | Promise<T>): Promise<T> =>
  page.evaluate(
    ([src]) => {
      const s = (window as unknown as { __editorTest: { store: StoreLite } }).__editorTest.store
      return new Function('s', `return (${src})(s)`)(s)
    },
    [fn.toString()]
  ) as Promise<T>

/** 手动保存（等同 ⌘S）：编辑器不再自动保存 */
const flush = (page: Page): Promise<void> => store(page, (s) => s.save())
const projectJson = (dir: string): ProjectLite => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as ProjectLite
const zoomOf = (dir: string, id: string): ZoomLite | undefined => projectJson(dir).zooms.find((z) => z.id === id)

async function box(l: Locator): Promise<{ x: number; y: number; width: number; height: number }> {
  const b = await l.boundingBox()
  if (!b) throw new Error('元素不可见')
  return b
}

/** 拖动：在起点按下，分步移动到终点，可在松手前执行 midDrag */
async function drag(
  page: Page,
  from: { x: number; y: number },
  to: { x: number; y: number },
  midDrag?: () => Promise<void>
): Promise<void> {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  const steps = 8
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / steps, from.y + ((to.y - from.y) * i) / steps)
  }
  if (midDrag) await midDrag()
  await page.mouse.up()
}

const block = (page: Page, id: string): Locator => page.locator(`[data-zoom-id="${id}"]`)

type Rect = { x: number; y: number; w: number; h: number }
const rectOf = (page: Page, selector: string): Promise<Rect | null> =>
  page.evaluate((sel) => {
    const el = document.querySelector(sel)
    if (!el) return null
    const r = el.getBoundingClientRect()
    return { x: r.left, y: r.top, w: r.width, h: r.height }
  }, selector)

const inside = (r: Rect, vw: number, vh: number): boolean => r.x >= -0.5 && r.y >= -0.5 && r.x + r.w <= vw + 0.5 && r.y + r.h <= vh + 0.5
const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w - 0.5 && b.x < a.x + a.w - 0.5 && a.y < b.y + b.h - 0.5 && b.y < a.y + a.h - 0.5

/** 1280×713 下：时间轴、参数区、导出按钮都在视口内且互不重叠；时间轴内各行也不重叠 */
async function assertLayout(page: Page, vw: number, vh: number): Promise<void> {
  const sel = {
    timeline: '.timeline-card',
    inspector: '.inspector-card',
    exportBtn: '#export-btn',
    ruler: '[data-testid="time-ruler"]',
    video: '[data-testid="video-track"]',
    zoom: '[data-testid="zoom-track"]',
    scrollbar: '[data-testid="tl-scrollbar"]',
    topbar: '.tl-topbar'
  }
  const r: Record<string, Rect> = {}
  for (const [k, s] of Object.entries(sel)) {
    const v = await rectOf(page, s)
    expect(v, `${k} 存在`).not.toBeNull()
    r[k] = v as Rect
    expect(inside(r[k], vw, vh), `${k} 在视口内 ${JSON.stringify(r[k])}`).toBe(true)
  }
  expect(overlap(r.timeline, r.inspector), '时间轴卡与参数卡不重叠').toBe(false)
  expect(overlap(r.exportBtn, r.timeline), '导出按钮与时间轴不重叠').toBe(false)
  expect(overlap(r.exportBtn, r.inspector), '导出按钮与参数区不重叠').toBe(false)
  const rows = ['topbar', 'ruler', 'video', 'zoom', 'scrollbar']
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) expect(overlap(r[rows[i]], r[rows[j]]), `${rows[i]} 与 ${rows[j]} 不重叠`).toBe(false)
  }
  // 时间轴各行都在时间轴卡内
  for (const k of rows) {
    expect(r[k].y >= r.timeline.y - 0.5 && r[k].y + r[k].h <= r.timeline.y + r.timeline.h + 0.5, `${k} 在时间轴卡内`).toBe(true)
  }
}

/** 所有片段文字和浮标：不截断（scrollWidth <= clientWidth） */
async function assertNoTruncation(page: Page): Promise<number> {
  return page.evaluate(() => {
    const els = [...document.querySelectorAll<HTMLElement>('[data-zoom-label], [data-testid="zoom-badge"], [data-testid="trim-tip"]')]
    const bad = els.filter((e) => e.scrollWidth > e.clientWidth + 0.5).map((e) => `${e.textContent}: ${e.scrollWidth}>${e.clientWidth}`)
    if (bad.length) throw new Error(`文字被截断：${bad.join(' | ')}`)
    return els.length
  })
}

test('1280×713：时间轴 / 参数区 / 导出按钮都在视口内且不重叠（浅色、深色截图）', async () => {
  test.setTimeout(60000)
  const win = await openEditor(newSession(), 1280, 713)
  await win.page.waitForTimeout(500)
  await expect(win.page.locator('#export-btn')).toBeEnabled({ timeout: 10000 })
  for (const theme of ['light', 'dark'] as const) {
    await setTheme(win, theme)
    await win.page.waitForTimeout(300)
    await assertLayout(win.page, 1280, 713)
    await win.page.screenshot({ path: join(RESULTS, `layout-${theme}-1280x713.png`) })
    // 选中一个片段后（浮出提示等）再看一张
    await store(win.page, (s) => s.selectZoom('auto-1'))
    await win.page.waitForTimeout(250)
    await assertLayout(win.page, 1280, 713)
    await win.page.screenshot({ path: join(RESULTS, `layout-${theme}-1280x713-selected.png`) })
    await store(win.page, (s) => s.selectZoom(null))
  }
  await setTheme(win, 'light')
})

test('缩放片段：选中 / 拖动 / 拉长不越界 / 方向键 / Delete，松手后保存（⌘S）', async () => {
  test.setTimeout(90000)
  const dir = newSession()
  const win = await openEditor(dir, 1280, 713)
  const page = win.page
  await flush(page) // 先落盘一份基线（编辑器不自动保存）

  // 选中 + 点空白取消
  await block(page, 'auto-1').click()
  expect(await store(page, (s) => s.selectedZoomId)).toBe('auto-1')
  await expect(page.getByTestId('zoom-empty')).toHaveCount(0) // 参数区已切到选中片段
  const lane = await box(page.getByTestId('zoom-track').locator('.lane'))
  await page.mouse.click(lane.x + lane.width - 20, lane.y + lane.height / 2)
  expect(await store(page, (s) => s.selectedZoomId)).toBeNull()

  // 整体拖动 auto-1：拖动中 project.json 不变；松手后 origin: manual 已保存
  const b1 = await box(block(page, 'auto-1'))
  const startBefore = zoomOf(dir, 'auto-1')!.start
  await drag(page, { x: b1.x + b1.width / 2, y: b1.y + b1.height / 2 }, { x: b1.x + b1.width / 2 + 60, y: b1.y + b1.height / 2 }, async () => {
    await page.waitForTimeout(900)
    expect(zoomOf(dir, 'auto-1')!.start).toBeCloseTo(startBefore, 5)
    expect(zoomOf(dir, 'auto-1')!.origin).toBe('auto')
    await expect(page.getByTestId('zoom-badge')).toBeVisible() // 拖动中的时间浮标
    await page.screenshot({ path: join(RESULTS, 'drag-in-progress.png') })
  })
  const moved = await store(page, (s) => s.project.zooms.find((z) => z.id === 'auto-1')!)
  expect(moved.origin).toBe('manual')
  expect(moved.start).toBeGreaterThan(startBefore + 0.3)
  expect(moved.end - moved.start).toBeCloseTo(1.5, 5) // 长度不变
  await flush(page)
  await expect.poll(() => zoomOf(dir, 'auto-1')?.origin, { timeout: 3000 }).toBe('manual')
  expect(zoomOf(dir, 'auto-1')!.start).toBeCloseTo(moved.start, 5)

  // 拉长右端：不越过相邻片段 auto-2（起点 3.6）
  const b1b = await box(block(page, 'auto-1'))
  await drag(page, { x: b1b.x + b1b.width - 2, y: b1b.y + b1b.height / 2 }, { x: b1b.x + b1b.width + 300, y: b1b.y + b1b.height / 2 })
  const grown = await store(page, (s) => s.project.zooms.find((z) => z.id === 'auto-1')!)
  const auto2 = await store(page, (s) => s.project.zooms.find((z) => z.id === 'auto-2')!)
  expect(grown.end).toBeLessThanOrEqual(auto2.start + 1e-6)
  expect(grown.end).toBeGreaterThanOrEqual(moved.end - 1e-6)
  await flush(page)
  await expect.poll(() => zoomOf(dir, 'auto-1')?.end, { timeout: 3000 }).toBeCloseTo(grown.end, 5)

  // 拖左端到右边很远：不短于 1 秒
  const b1c = await box(block(page, 'auto-1'))
  await drag(page, { x: b1c.x + 2, y: b1c.y + b1c.height / 2 }, { x: b1c.x + b1c.width + 200, y: b1c.y + b1c.height / 2 })
  const shrunk = await store(page, (s) => s.project.zooms.find((z) => z.id === 'auto-1')!)
  expect(shrunk.end - shrunk.start).toBeGreaterThanOrEqual(1 - 1e-6)

  // 方向键：选中 auto-2，→ 微调 0.1s；← 退回；再 ← 被前一个片段挡住
  await block(page, 'auto-2').click()
  const s0 = auto2.start
  await page.keyboard.press('ArrowRight')
  await expect.poll(() => store(page, (s) => s.project.zooms.find((z) => z.id === 'auto-2')!.start)).toBeCloseTo(s0 + 0.1, 5)
  await flush(page)
  await expect.poll(() => zoomOf(dir, 'auto-2')?.start, { timeout: 3000 }).toBeCloseTo(s0 + 0.1, 5)
  await page.keyboard.press('Shift+ArrowLeft') // 1 秒，被 auto-1 挡住
  const after = await store(page, (s) => ({ a1: s.project.zooms.find((z) => z.id === 'auto-1')!, a2: s.project.zooms.find((z) => z.id === 'auto-2')! }))
  expect(after.a2.start).toBeGreaterThanOrEqual(after.a1.end - 1e-6)

  // Delete 删除选中片段
  await page.keyboard.press('Delete')
  expect(await store(page, (s) => s.project.zooms.some((z) => z.id === 'auto-2'))).toBe(false)
  await flush(page)
  await expect.poll(() => zoomOf(dir, 'auto-2'), { timeout: 3000 }).toBeUndefined()
})

test('裁剪：拖手柄改 trim、最短 1 秒、播放头被限制在有效区间；播放头拖动与缩放档位', async () => {
  test.setTimeout(90000)
  const dir = newSession()
  const win = await openEditor(dir, 1280, 713)
  const page = win.page
  await flush(page)

  // 时间轴的像素换算要等轨道宽度量好：裁剪区间铺满轨道后再取手柄位置
  const laneWidth = (await box(page.getByTestId('video-track').locator('.lane'))).width
  await expect.poll(async () => (await box(page.getByTestId('trim-active'))).width).toBeGreaterThan(laneWidth - 4)

  // 起点手柄向右拖：trim.start 变大，播放头被推到 trim.start
  const hs = await box(page.getByTestId('trim-handle-start'))
  await drag(page, { x: hs.x + 5, y: hs.y + hs.height / 2 }, { x: hs.x + 5 + 100, y: hs.y + hs.height / 2 }, async () => {
    await expect(page.getByTestId('trim-tip')).toBeVisible()
    await page.waitForTimeout(900)
    expect(projectJson(dir).trim.start).toBe(0) // 拖动中不保存
  })
  const t1 = await store(page, (s) => s.project.trim)
  expect(t1.start).toBeGreaterThan(0.6)
  // 100px ≈ 1 秒。拖过头时后面的终点会停在 6（录制末尾），在这里就报出来
  expect(t1.start, `轨道宽 ${laneWidth}`).toBeLessThan(1.6)
  await flush(page)
  await expect.poll(() => projectJson(dir).trim.start, { timeout: 3000 }).toBeCloseTo(t1.start, 5)
  await expect.poll(() => store(page, (s) => s.currentTime)).toBeGreaterThanOrEqual(t1.start - 1e-3)

  // 点刻度尺最左侧（被裁掉的区域）：播放头不进入裁掉的区域
  const ruler = await box(page.getByTestId('time-ruler'))
  await page.mouse.click(ruler.x + 3, ruler.y + ruler.height / 2)
  await expect.poll(() => store(page, (s) => s.currentTime)).toBeGreaterThanOrEqual(t1.start - 1e-3)

  // 终点手柄向左拖很远：有效时长不小于 1 秒
  const he = await box(page.getByTestId('trim-handle-end'))
  await drag(page, { x: he.x + 5, y: he.y + he.height / 2 }, { x: he.x + 5 - 1000, y: he.y + he.height / 2 })
  const t2 = await store(page, (s) => s.project.trim)
  expect(t2.end - t2.start).toBeGreaterThanOrEqual(1 - 1e-6)
  expect(t2.end - t2.start).toBeLessThan(1.15)
  await flush(page)
  await expect.poll(() => projectJson(dir).trim.end, { timeout: 3000 }).toBeCloseTo(t2.end, 5)
  await page.screenshot({ path: join(RESULTS, 'trim-min.png') })

  // 键盘：手柄 ← / → 微调
  await page.getByTestId('trim-handle-end').focus()
  await page.keyboard.press('Shift+ArrowRight')
  expect((await store(page, (s) => s.project.trim)).end).toBeGreaterThan(t2.end + 0.9)
})

test('播放头：点击刻度尺定位、拖动实时预览；缩放档位与横向滚动', async () => {
  test.setTimeout(90000)
  const win = await openEditor(newSession(), 1280, 713)
  const page = win.page

  const ruler = await box(page.getByTestId('time-ruler'))
  // 点击刻度尺 50% 处 ≈ 3 秒
  await page.mouse.click(ruler.x + ruler.width * 0.5, ruler.y + ruler.height / 2)
  await expect.poll(() => store(page, (s) => s.currentTime)).toBeGreaterThan(2.7)
  expect(await store(page, (s) => s.currentTime)).toBeLessThan(3.3)

  // 拖动播放头到 25%
  const head = await box(page.getByTestId('playhead').locator('.head'))
  const from = { x: head.x + head.width / 2, y: head.y + head.height / 2 }
  await drag(page, from, { x: ruler.x + ruler.width * 0.25, y: from.y }, async () => {
    // 拖动中预览已经跟随
    await expect.poll(() => store(page, (s) => s.currentTime)).toBeLessThan(2.0)
  })
  // 松手时可能还有一次较早位置的跳转没完成，它结束时会短暂写回旧时间；
  // 视频停在最后位置、不再跳转时才算收敛
  await expect
    .poll(() =>
      page.evaluate(() => {
        const v = document.querySelector('video') as HTMLVideoElement
        return !v.seeking && v.currentTime > 1.2 && v.currentTime < 1.8
      })
    )
    .toBe(true)
  const t = await store(page, (s) => s.currentTime)
  expect(t).toBeGreaterThan(1.2)
  expect(t).toBeLessThan(1.8)

  // 缩放档位：+ → 200%，刻度变密，滚动条滑块变为一半宽
  await page.getByTestId('tl-zoom-in').click()
  await expect(page.getByTestId('tl-zoom-val')).toHaveText('200%')
  const track = await box(page.getByTestId('tl-scrollbar'))
  const thumb = await box(page.getByTestId('tl-scrollbar').locator('[data-thumb]'))
  expect(thumb.width / track.width).toBeCloseTo(0.5, 1)
  await page.keyboard.press('ControlOrMeta+0')
  await expect(page.getByTestId('tl-zoom-val')).toHaveText('100%')
  await page.keyboard.press('ControlOrMeta+=')
  await page.keyboard.press('ControlOrMeta+=')
  await expect(page.getByTestId('tl-zoom-val')).toHaveText('400%')
  await page.getByTestId('tl-zoom-out').click()
  await expect(page.getByTestId('tl-zoom-val')).toHaveText('200%')
})

/** 3 分钟、12 个片段（其中一个 1.2 秒）：通过 store 注入 */
async function injectWorstCase(page: Page): Promise<void> {
  await store(page, (s) => {
    s.meta = { ...s.meta, durationSec: 180 }
    s.project.trim = { start: 0, end: 180 }
    const starts = [4, 20, 33, 47, 52, 66, 81, 95, 103, 118, 140, 163]
    s.project.zooms = starts.map((start, i) => ({
      id: `auto-${i + 1}`,
      start,
      end: start + (i === 4 ? 1.2 : i === 8 ? 5 : 6 + (i % 3)),
      scale: 1.2 + (i % 8) * 0.2,
      focus: 'follow',
      origin: i % 4 === 2 ? 'manual' : 'auto'
    }))
  })
}

test('最坏情况（3 分钟 / 12 个片段含 1.2 秒）：浅色 / 深色 × 1440×900 / 1100×700，文字不截断', async () => {
  test.setTimeout(120000)
  const win = await openEditor(newSession(), 1440, 900)
  const page = win.page
  await injectWorstCase(page)
  await page.waitForTimeout(400)
  expect(await page.locator('[data-zoom-id]').count()).toBe(12)

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(win, theme)
    for (const [w, h] of [
      [1440, 900],
      [1100, 700]
    ] as const) {
      await resizeWindow(win, w, h)
      await store(page, (s) => s.selectZoom(null))
      await page.waitForTimeout(200)
      await assertLayout(page, w, h)
      await assertNoTruncation(page)
      await page.screenshot({ path: join(RESULTS, `worst-${theme}-${w}x${h}.png`) })

      // 选中 1.2 秒的片段：浮标出现且不截断；片段至少 16px 宽，且不压到相邻片段
      await store(page, (s) => s.selectZoom('auto-5'))
      await expect(page.getByTestId('zoom-badge')).toBeVisible()
      await expect(page.getByTestId('zoom-badge')).toContainText('1.2s')
      await assertNoTruncation(page)
      await page.waitForTimeout(300) // 等浮标和选中环的 150ms 动画结束再截图
      const widths = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-zoom-id]')].map((e) => {
          const r = e.getBoundingClientRect()
          return { id: e.dataset['zoomId'], left: r.left, right: r.right, w: r.width, label: !!e.querySelector('[data-zoom-label]') }
        })
      )
      for (const b of widths) expect(b.w, `${b.id} 宽度`).toBeGreaterThanOrEqual(15.5)
      const sorted = [...widths].sort((a, b) => a.left - b.left)
      for (let i = 1; i < sorted.length; i++) expect(sorted[i].left, `${sorted[i].id} 不压前一个`).toBeGreaterThanOrEqual(sorted[i - 1].right - 0.6)
      for (const b of widths) expect(b.label, `${b.id} 文字与宽度一致`).toBe(b.w >= 44)
      await page.screenshot({ path: join(RESULTS, `worst-${theme}-${w}x${h}-selected-1.2s.png`) })

      // 放大到 800%，1.2 秒片段变宽后出现文字，仍不截断
      for (let i = 0; i < 3; i++) await page.getByTestId('tl-zoom-in').click()
      await expect(page.getByTestId('tl-zoom-val')).toHaveText('800%')
      await store(page, (s) => s.selectZoom('auto-5'))
      expect(await assertNoTruncation(page)).toBeGreaterThan(0) // 800% 下块内文字出现
      await page.screenshot({ path: join(RESULTS, `worst-${theme}-${w}x${h}-800.png`) })
      await page.keyboard.press('ControlOrMeta+0')
    }
  }
  await setTheme(win, 'light')
})
