import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData, noGpu, NO_GPU_REASON } from './userData'

const PAGE = join(__dirname, '../../out/renderer/index.html')
const PRELOAD = join(__dirname, '../../out/preload/index.js')
// 以项目根目录启动（等同 electron .）：app.getAppPath() 才是项目根，内置壁纸（resources/wallpapers）才找得到
const MAIN = join(__dirname, '../..')
const FIXTURE = join(__dirname, '../fixtures/rec-synthetic')
const RESULTS = join(__dirname, '../../test-results/t6a')
const MAX_MEAN_DIFF = 3

let app: ElectronApplication
let harness: Page // 隐藏的 harness 窗口（导出测试页）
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
  background: { type: string; value: string }
  frame: { padding: number; radius: number; shadow: number }
  cursor: { size: number; smoothing: number; click: string }
}
interface StoreLite {
  project: ProjectLite
  currentTime: number
  playing: boolean
  previewReady: boolean
  selectedZoomId: string | null
  seek(t: number): Promise<void>
  selectZoom(id: string | null): void
  setZoomScale(id: string, scale: number): void
  addZoom(): ZoomLite | null
  deleteZoom(id: string): void
  save(): Promise<void>
  playbackStats(): { frames: number; playingMs: number; fps: number }
}
type Win = { page: Page; id: number }

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-editor-'))
  mkdirSync(join(tmp, 'rec'), { recursive: true })
  mkdirSync(RESULTS, { recursive: true })
  app = await electron.launch({
    args: [MAIN, ...isolatedUserData()],
    env: {
      ...process.env,
      ...isolatedLogEnv(),
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      SCREENRECORDING_MEDIA_ROOTS: `${join(tmp, 'rec')}${delimiter}${tmp}`
    }
  })
  harness = await app.firstWindow()
  harness.on('pageerror', (e) => process.stderr.write(`[harness pageerror] ${e.message}\n`))
})

// 上一个用例失败时窗口可能没关：全部关掉，避免遮挡后面的用例（被遮挡的窗口会被降帧）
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

/** 把 fixture 复制成一个新的会话目录（编辑器会往里写 project.json，不能碰原 fixture） */
function newSession(): string {
  const dir = join(tmp, 'rec', `session-${++counter}`)
  cpSync(FIXTURE, dir, { recursive: true })
  return dir
}

/** 新开一个编辑器窗口（内容区 w×h），等页面出现 */
async function openEditor(dir: string, w = 1440, h = 900): Promise<Win> {
  const pagePromise = app.waitForEvent('window', { predicate: (p) => p.url().includes('view=editor') })
  const id = await app.evaluate(
    ({ BrowserWindow }, a) => {
      const win = new BrowserWindow({
        width: a.w,
        height: a.h,
        useContentSize: true,
        // 测试机屏幕可能小于 1440×900（macOS 会把窗口压到工作区内）：允许超出屏幕，按设计尺寸测
        enableLargerThanScreen: true,
        x: 0,
        y: 0,
        minWidth: 1100,
        minHeight: 700,
        webPreferences: { preload: a.preload, contextIsolation: true, sandbox: true, nodeIntegration: false }
      })
      win.focus()
      void win.loadURL(`file://${a.page}?view=editor&dir=${encodeURIComponent(a.dir)}`)
      return win.id
    },
    { w, h, preload: PRELOAD, page: PAGE, dir }
  )
  const page = await pagePromise
  page.on('pageerror', (e) => process.stderr.write(`[editor pageerror] ${e.message}\n`))
  return { page, id }
}

async function closeWindow(win: Win): Promise<void> {
  await app.evaluate(({ BrowserWindow }, id) => BrowserWindow.fromId(id)?.close(), win.id)
}

async function resizeWindow(win: Win, w: number, h: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, a) => BrowserWindow.fromId(a.id)?.setContentSize(a.w, a.h), { id: win.id, w, h })
  await win.page.waitForTimeout(600)
}

async function setTheme(theme: 'light' | 'dark'): Promise<void> {
  await app.evaluate(({ nativeTheme }, t) => {
    nativeTheme.themeSource = t
  }, theme)
}

const store = <T>(page: Page, fn: (s: StoreLite) => T | Promise<T>): Promise<T> =>
  page.evaluate(
    ([src]) => {
      const s = (window as unknown as { __editorTest: { store: StoreLite } }).__editorTest.store
      return new Function('s', `return (${src})(s)`)(s)
    },
    [fn.toString()]
  ) as Promise<T>

async function ready(win: Win): Promise<void> {
  await expect(win.page.locator('#preview-canvas')).toBeVisible({ timeout: 10000 })
}

/** 预览画布当前内容（PNG data URL） */
const canvasPng = (page: Page): Promise<string> =>
  page.evaluate(() => (document.getElementById('preview-canvas') as HTMLCanvasElement).toDataURL('image/png'))

/** 手动保存（等同 ⌘S）：编辑器不再自动保存 */
const flush = (page: Page): Promise<void> => store(page, (s) => s.save())
const projectJson = (dir: string): ProjectLite => JSON.parse(readFileSync(join(dir, 'project.json'), 'utf8')) as ProjectLite

test('打开：3 秒内退出加载态，画布有画面；浅色/深色 × 1440×900 / 1100×700 截图', async () => {
  test.setTimeout(60000)
  const dir = newSession()
  const t0 = Date.now()
  const win = await openEditor(dir)
  await ready(win)
  const elapsed = Date.now() - t0
  process.stdout.write(`editor ready in ${elapsed} ms\n`)
  expect(elapsed).toBeLessThan(3000)

  // 画面不是纯色：取画布上几个点比较
  const distinct = await win.page.evaluate(async () => {
    const c = document.getElementById('preview-canvas') as HTMLCanvasElement
    const img = new Image()
    img.src = c.toDataURL('image/png')
    await img.decode()
    const t = document.createElement('canvas')
    t.width = img.width
    t.height = img.height
    const ctx = t.getContext('2d') as CanvasRenderingContext2D
    ctx.drawImage(img, 0, 0)
    const pts: [number, number][] = [[0.05, 0.05], [0.5, 0.5], [0.9, 0.9], [0.5, 0.2], [0.2, 0.7]]
    return new Set(pts.map(([x, y]) => ctx.getImageData(Math.floor(x * img.width), Math.floor(y * img.height), 1, 1).data.join(','))).size
  })
  expect(distinct).toBeGreaterThan(2)

  // 未选中状态：当前缩放卡显示「未选中缩放片段」
  await expect(win.page.getByTestId('zoom-empty')).toBeVisible()
  await expect(win.page.getByText('未选中缩放片段')).toBeVisible()

  for (const theme of ['light', 'dark'] as const) {
    await setTheme(theme)
    await win.page.emulateMedia({ colorScheme: theme })
    await resizeWindow(win, 1440, 900)
    await win.page.screenshot({ path: join(RESULTS, `${theme}-1440x900.png`) })
    await resizeWindow(win, 1100, 700)
    await expect(win.page.locator('[data-compact="true"]')).toHaveCount(1)
    await win.page.screenshot({ path: join(RESULTS, `${theme}-1100x700.png`) })
  }
  await setTheme('light')
  await closeWindow(win)
})

test('选中片段：选中 / 删除 / 添加缩放 与 Esc、小窗口分页自动切换', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  const dir = newSession()
  const win = await openEditor(dir)
  await ready(win)
  const first = await store(win.page, (s) => s.project.zooms[0]?.id ?? null)
  expect(first).not.toBeNull()
  await store(win.page, (s) => s.selectZoom('auto-1'))
  await expect(win.page.getByTestId('zoom-card')).toBeVisible()
  await expect(win.page.getByTestId('zoom-card').getByText('自动生成')).toBeVisible()
  await win.page.keyboard.press('Escape')
  await expect(win.page.getByTestId('zoom-empty')).toBeVisible()

  // 添加缩放：以当前时间为起点、手动片段、被选中
  const before = await store(win.page, (s) => s.project.zooms.length)
  await win.page.getByRole('button', { name: '添加缩放' }).click()
  await expect(win.page.getByTestId('zoom-card')).toBeVisible()
  await expect(win.page.getByTestId('zoom-card').getByText('手动修改')).toBeVisible()
  expect(await store(win.page, (s) => s.project.zooms.length)).toBe(before + 1)
  const added = await store(win.page, (s) => s.project.zooms.find((z) => z.id === s.selectedZoomId))
  expect(added?.origin).toBe('manual')
  // 不与其它片段重叠
  const zs = await store(win.page, (s) => [...s.project.zooms].sort((a, b) => a.start - b.start))
  for (let i = 1; i < zs.length; i++) expect(zs[i].start).toBeGreaterThanOrEqual(zs[i - 1].end - 1e-9)

  // 删除
  await win.page.getByRole('button', { name: '删除缩放片段' }).click()
  expect(await store(win.page, (s) => s.project.zooms.length)).toBe(before)

  // 小窗口：选中片段自动切到「当前缩放」页，其它页可切换
  await resizeWindow(win, 1100, 700)
  await win.page.getByRole('radio', { name: '光标' }).click()
  await expect(win.page.getByTestId('page-cursor')).toBeVisible()
  await store(win.page, (s) => s.selectZoom('auto-1'))
  await expect(win.page.getByTestId('page-zoom')).toBeVisible()
  await expect(win.page.getByText('缩放片段', { exact: true })).toBeVisible()
  await closeWindow(win)
})

test('播放 2 秒时间前进约 2 秒；跳到 1.85 秒的预览与导出帧平均绝对差 < 3', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(120000)
  const dir = newSession()
  const win = await openEditor(dir)
  await ready(win)
  await expect(win.page.locator('#time-current')).toHaveText('00:00.0')

  // 静音播放：有声时要等声音设备启动，蓝牙耳机会让起播慢 0.4–0.9 秒，这里只测播放本身
  await win.page.locator('video').evaluate((v: HTMLVideoElement) => void (v.muted = true))
  await win.page.locator('#play-btn').click()
  await expect.poll(() => store(win.page, (s) => s.playing)).toBe(true)
  await win.page.waitForTimeout(2000)
  const t = await store(win.page, (s) => s.currentTime)
  await win.page.locator('#play-btn').click()
  expect(await store(win.page, (s) => s.playing)).toBe(false)
  process.stdout.write(`played 2s -> currentTime ${t.toFixed(3)}\n`)
  expect(t).toBeGreaterThan(1.7)
  expect(t).toBeLessThan(2.4)

  // 跳到 1.85 秒：画面渲染完成后取画布
  await store(win.page, (s) => s.seek(1.85))
  await expect(win.page.locator('#time-current')).toHaveText('00:01.8')
  const previewPng = await canvasPng(win.page)
  writeFileSync(join(RESULTS, 'preview-1.85.png'), Buffer.from(previewPng.split(',')[1], 'base64'))

  // 导出 harness：同一份默认工程导出 → 解码 1.85 秒的帧 → 缩到预览画布尺寸后逐像素比较
  await harness.goto(`file://${PAGE}?harness=export&dir=${encodeURIComponent(dir)}`)
  await expect(harness.locator('#status')).toHaveText('ready', { timeout: 20000 })
  const out = join(tmp, `diff-${counter}.mp4`)
  const exported = await harness.evaluate(async (outPath) => {
    const h = (window as unknown as { __exportHarness: { run(o: string): Promise<unknown>; compare(o: string, t: number[]): Promise<{ exportedPng: string }[]> } }).__exportHarness
    await h.run(outPath)
    return (await h.compare(outPath, [1.85]))[0].exportedPng
  }, out)
  writeFileSync(join(RESULTS, 'export-1.85.png'), Buffer.from(exported.split(',')[1], 'base64'))
  const diff = await harness.evaluate(
    async ([a, b]) => {
      const load = async (src: string): Promise<HTMLImageElement> => {
        const img = new Image()
        img.src = src
        await img.decode()
        return img
      }
      const pv = await load(a)
      const ex = await load(b)
      const draw = (img: HTMLImageElement): Uint8ClampedArray => {
        const c = document.createElement('canvas')
        c.width = pv.width
        c.height = pv.height
        const ctx = c.getContext('2d') as CanvasRenderingContext2D
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, pv.width, pv.height)
        return ctx.getImageData(0, 0, pv.width, pv.height).data
      }
      const da = draw(pv)
      const db = draw(ex)
      let sum = 0
      let n = 0
      for (let k = 0; k < da.length; k += 4) {
        sum += Math.abs(da[k] - db[k]) + Math.abs(da[k + 1] - db[k + 1]) + Math.abs(da[k + 2] - db[k + 2])
        n += 3
      }
      return { mean: sum / n, w: pv.width, h: pv.height, ew: ex.width, eh: ex.height }
    },
    [previewPng, exported]
  )
  process.stdout.write(`preview vs export @1.85s: mean abs diff ${diff.mean.toFixed(3)} (${diff.w}x${diff.h} vs ${diff.ew}x${diff.eh})\n`)
  writeFileSync(join(RESULTS, 'consistency.json'), JSON.stringify(diff, null, 2))
  expect(diff.mean).toBeLessThan(MAX_MEAN_DIFF)
  await harness.goto(`file://${PAGE}`)
  await closeWindow(win)
})

test('改缩放倍数：project.json 里 scale 与 origin: manual 已保存（含滑块键盘操作）', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  const dir = newSession()
  const win = await openEditor(dir)
  await ready(win)
  expect(await store(win.page, (s) => s.project.zooms.find((z) => z.id === 'auto-1')?.origin)).toBe('auto')

  await store(win.page, (s) => {
    s.selectZoom('auto-1')
    s.setZoomScale('auto-1', 2.5)
  })
  await expect(win.page.getByTestId('zoom-card').getByText('2.5×')).toBeVisible()
  await flush(win.page)
  await expect.poll(() => projectJson(dir).zooms.find((z) => z.id === 'auto-1')?.scale, { timeout: 3000 }).toBe(2.5)
  expect(projectJson(dir).zooms.find((z) => z.id === 'auto-1')?.origin).toBe('manual')

  // 滑块键盘：→ 加一档（0.1×）
  await win.page.getByRole('slider', { name: '放大倍数' }).focus()
  await win.page.keyboard.press('ArrowRight')
  await flush(win.page)
  await expect.poll(() => projectJson(dir).zooms.find((z) => z.id === 'auto-1')?.scale, { timeout: 3000 }).toBe(2.6)
  // 删除键删除选中片段
  await win.page.locator('body').click({ position: { x: 5, y: 5 } })
  await win.page.keyboard.press('Delete')
  await flush(win.page)
  await expect.poll(() => projectJson(dir).zooms.some((z) => z.id === 'auto-1'), { timeout: 3000 }).toBe(false)
  await closeWindow(win)
})

test('改背景、留白、光标大小：画面变化、已保存；关闭窗口重开仍在', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(60000)
  const dir = newSession()
  const win = await openEditor(dir)
  await ready(win)
  const p0 = await canvasPng(win.page)

  // 背景：壁纸页签 → 第 2 张
  await win.page.getByRole('radio', { name: '壁纸' }).click()
  await win.page.getByRole('button', { name: '靛青折影' }).click()
  await expect(win.page.getByRole('button', { name: '靛青折影' })).toHaveAttribute('aria-pressed', 'true')
  await expect.poll(async () => (await canvasPng(win.page)) !== p0, { timeout: 5000 }).toBe(true)
  const p1 = await canvasPng(win.page)
  // 壁纸真的画上了：左上角（留白区）不是黑底
  await expect
    .poll(
      () =>
        win.page.evaluate(async () => {
          const c = document.getElementById('preview-canvas') as HTMLCanvasElement
          const img = new Image()
          img.src = c.toDataURL('image/png')
          await img.decode()
          const k = document.createElement('canvas')
          k.width = img.width
          k.height = img.height
          const ctx = k.getContext('2d') as CanvasRenderingContext2D
          ctx.drawImage(img, 0, 0)
          const d = ctx.getImageData(4, 4, 1, 1).data
          return Math.max(d[0], d[1], d[2])
        }),
      { timeout: 5000 }
    )
    .toBeGreaterThan(24)

  // 留白：→ 三次（8% → 11%）；光标大小：→ 两次（1.5× → 1.7×）
  const pad = win.page.getByRole('slider', { name: '留白' })
  await pad.focus()
  for (let i = 0; i < 3; i++) await win.page.keyboard.press('ArrowRight')
  const cur = win.page.getByRole('slider', { name: '光标大小' })
  await cur.focus()
  for (let i = 0; i < 2; i++) await win.page.keyboard.press('ArrowRight')
  await expect(win.page.getByText('11%')).toBeVisible()
  await expect(win.page.getByText('1.7×')).toBeVisible()
  await expect.poll(async () => (await canvasPng(win.page)) !== p1, { timeout: 5000 }).toBe(true)

  // 未保存时 project.json 不存在；按 ⌘S（Windows 为 Ctrl+S）后才写入
  expect(existsSync(join(dir, 'project.json'))).toBe(false)
  await win.page.locator('body').click({ position: { x: 5, y: 5 } })
  await win.page.keyboard.press(process.platform === 'darwin' ? 'Meta+S' : 'Control+S')
  await expect.poll(() => (existsSync(join(dir, 'project.json')) ? projectJson(dir).frame.padding : -1), { timeout: 5000 }).toBeCloseTo(0.11, 5)
  expect(await store(win.page, (s) => (s as unknown as { dirty: boolean }).dirty)).toBe(false)
  await closeWindow(win)
  const saved = projectJson(dir)
  expect(saved.background).toEqual({ type: 'wallpaper', value: 'wallpaper-2' })
  expect(saved.cursor.size).toBeCloseTo(1.7, 5)

  // 重开
  const win2 = await openEditor(dir)
  await ready(win2)
  const again = await store(win2.page, (s) => ({ bg: s.project.background, pad: s.project.frame.padding, size: s.project.cursor.size }))
  expect(again.bg).toEqual({ type: 'wallpaper', value: 'wallpaper-2' })
  expect(again.pad).toBeCloseTo(0.11, 5)
  expect(again.size).toBeCloseTo(1.7, 5)
  await expect(win2.page.getByRole('button', { name: '靛青折影' })).toHaveAttribute('aria-pressed', 'true')
  await closeWindow(win2)
})

test('打不开录制：显示错误文字和「打开录制文件夹」', async () => {
  const dir = newSession()
  writeFileSync(join(dir, 'project.json'), '{ 损坏')
  const win = await openEditor(dir)
  await expect(win.page.locator('#editor-error')).toContainText('无法打开录制：', { timeout: 10000 })
  await expect(win.page.getByRole('button', { name: '打开录制文件夹' })).toBeVisible()
  await win.page.screenshot({ path: join(RESULTS, 'error.png') })
  await closeWindow(win)
})

test('连续播放 5 秒的平均渲染帧率', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(60000)
  const dir = newSession()
  const win = await openEditor(dir)
  await ready(win)
  await win.page.locator('#play-btn').click()
  await expect.poll(() => store(win.page, (s) => s.playing)).toBe(true)
  await win.page.waitForTimeout(5000)
  const stats = await store(win.page, (s) => s.playbackStats())
  await win.page.locator('#play-btn').click()
  process.stdout.write(`playback 5s: ${stats.frames} frames / ${(stats.playingMs / 1000).toFixed(2)} s = ${stats.fps.toFixed(1)} fps\n`)
  writeFileSync(join(RESULTS, 'perf.json'), JSON.stringify({ source: 'tests/fixtures/rec-synthetic', ...stats }, null, 2))
  expect(stats.playingMs).toBeGreaterThan(4500)
  expect(stats.fps).toBeGreaterThanOrEqual(50)
  await closeWindow(win)
})

test('不保存就关闭的改动不会落盘：重开后还是原样', async () => {
  const dir = newSession()
  const win = await openEditor(dir)
  await ready(win)
  await store(win.page, (s) => {
    s.selectZoom('auto-1')
    s.setZoomScale('auto-1', 2.5)
  })
  expect(await store(win.page, (s) => (s as unknown as { dirty: boolean }).dirty)).toBe(true)
  await closeWindow(win)
  expect(existsSync(join(dir, 'project.json'))).toBe(false)
  const win2 = await openEditor(dir)
  await ready(win2)
  expect(await store(win2.page, (s) => s.project.zooms.find((z) => z.id === 'auto-1')?.scale)).not.toBe(2.5)
  await closeWindow(win2)
})
