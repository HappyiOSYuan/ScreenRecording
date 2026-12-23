// 真实光标样式：预览里画出的样式 / 热点 / 透明度、静止时隐藏开关、预览与导出一致。
// 录制目录由假录制程序生成，源画面换成纯灰（gray.mp4），画面上和灰色不同的像素就是光标。
import { execFileSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { computeLayout } from '../../src/core/layout'
import { CUSTOM, HIDDEN, KINDS, REST, shapeStart } from '../fixtures/fakeCursor.mjs'
import { isolatedLogEnv, isolatedUserData, noGpu, NO_GPU_REASON } from './userData'

const ROOT = join(__dirname, '../..')
const PAGE = join(ROOT, 'out/renderer/index.html')
const PRELOAD = join(ROOT, 'out/preload/index.js')
const FAKE = join(__dirname, '../fixtures/fake-recorder.mjs')
const GRAY = join(__dirname, '../fixtures/gray.mp4')
const ASSETS = join(ROOT, 'src/renderer/src/compositor/assets')
const RESULTS = join(ROOT, 'test-results/cursor')

/** 与 compositor/cursor.ts 一致的热点（24×24 视口），见设计交付说明 */
const HOT: Record<string, [number, number]> = { arrow: [3, 2], pointer: [9, 2] }
const VECTOR = KINDS.slice(0, -1)
/** 每种样式取样的时刻：该样式区间的中段 */
const at = (i: number): number => (i === 0 ? 0.7 : shapeStart(i) + 0.1)
const CUSTOM_AT = 3.5

interface StoreLite {
  project: { cursor: { size: number; hideWhenIdle: boolean }; frame: { padding: number }; zooms: { id: string }[] }
  dirty: boolean
  seek(t: number): Promise<void>
  deleteZoom(id: string): void
  setCursor(patch: { hideWhenIdle?: boolean; smoothing?: number }): void
  save(): Promise<void>
}
interface Geometry {
  /** 静止位置在画布上的坐标 */
  px: number
  py: number
  /** 1 个「点」对应的画布像素（含光标大小） */
  unit: number
}

let app: ElectronApplication
let first: Page
let tmp: string
let logDir: string
let counter = 0

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-cursor-'))
  mkdirSync(RESULTS, { recursive: true })
  const env = isolatedLogEnv()
  logDir = env.SCREENRECORDING_LOG_DIR
  app = await electron.launch({
    args: [ROOT, ...isolatedUserData()],
    env: { ...process.env, ...env, SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'), SCREENRECORDING_MEDIA_ROOTS: `${join(tmp, 'rec')}${delimiter}${tmp}` }
  })
  first = await app.firstWindow()
})

const closeEditors = (): Promise<void> =>
  app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('view=editor')) w.destroy()
  })

test.afterEach(async () => {
  await app.evaluate(({ nativeTheme }) => {
    nativeTheme.themeSource = 'light'
  })
  await closeEditors()
})

test.afterAll(async () => {
  await app?.close()
  rmSync(tmp, { recursive: true, force: true })
})

/** 用假录制程序录一段，再把画面换成纯灰 */
function newRecording(): string {
  const dir = join(tmp, 'rec', `session-${++counter}`)
  execFileSync(process.execPath, [FAKE, 'record', '--out', dir], { input: 'stop\n' })
  copyFileSync(GRAY, join(dir, 'screen.mp4'))
  return dir
}

async function openEditor(dir: string, w = 1440, h = 900): Promise<Page> {
  const pagePromise = app.waitForEvent('window', { predicate: (p) => p.url().includes('view=editor') })
  await app.evaluate(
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
      void win.loadURL(`file://${o.page}?view=editor&dir=${encodeURIComponent(o.dir)}`)
    },
    { w, h, dir, preload: PRELOAD, page: PAGE }
  )
  const page = await pagePromise
  page.on('pageerror', (e) => process.stderr.write(`[editor pageerror] ${e.message}\n`))
  await expect(page.locator('#preview-canvas')).toBeVisible({ timeout: 15000 })
  return page
}

const store = <T>(page: Page, fn: (s: StoreLite) => T | Promise<T>): Promise<T> =>
  page.evaluate(
    ([src]) => {
      const s = (window as unknown as { __editorTest: { store: StoreLite } }).__editorTest.store
      return new Function('s', `return (${src})(s)`)(s)
    },
    [fn.toString()]
  ) as Promise<T>

/** 去掉缩放片段（镜头不动）、关掉平滑（光标正好停在静止位置），返回静止位置在画布上的坐标 */
async function prepare(page: Page): Promise<Geometry> {
  await store(page, (s) => {
    for (const z of [...s.project.zooms]) s.deleteZoom(z.id)
    s.setCursor({ smoothing: 0 })
  })
  const { w, h, padding, size } = await page.evaluate(() => {
    const c = document.getElementById('preview-canvas') as HTMLCanvasElement
    const s = (window as unknown as { __editorTest: { store: StoreLite } }).__editorTest.store
    return { w: c.width, h: c.height, padding: s.project.frame.padding, size: s.project.cursor.size }
  })
  const { content } = computeLayout({ outW: w, outH: h, frameW: 2560, frameH: 1600, padding })
  const k = content.w / 2560
  return { px: content.x + REST.x * k, py: content.y + REST.y * k, unit: 2 * size * k }
}

/** 跳到 t 秒后取预览画布（PNG data URL） */
async function shot(page: Page, t: number): Promise<string> {
  await page.evaluate(async (time) => {
    const s = (window as unknown as { __editorTest: { store: StoreLite } }).__editorTest.store
    await s.seek(time)
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  }, t)
  return page.evaluate(() => (document.getElementById('preview-canvas') as HTMLCanvasElement).toDataURL('image/png'))
}

/** 静止位置周围与灰底不同的像素：数量、包围盒、最大差值；diff 是与各矢量图模板的平均差 */
async function inspect(page: Page, png: string, g: Geometry, templates: string[] = []) {
  const svgs = templates.map((k) => ({
    hot: HOT[k] ?? [12, 12],
    url: `data:image/svg+xml;base64,${readFileSync(join(ASSETS, `cursor-${k}.svg`)).toString('base64')}`
  }))
  return page.evaluate(
    async ({ png, g, svgs }) => {
      const load = async (src: string): Promise<HTMLImageElement> => {
        const img = new Image()
        img.src = src
        await img.decode()
        return img
      }
      const half = Math.ceil(28 * g.unit)
      const x0 = Math.round(g.px) - half
      const y0 = Math.round(g.py) - half
      const n = half * 2
      const c = document.createElement('canvas')
      c.width = c.height = n
      const ctx = c.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D
      ctx.drawImage(await load(png), -x0, -y0)
      const data = ctx.getImageData(0, 0, n, n).data
      const bg = [data[0], data[1], data[2]]
      let count = 0
      let max = 0
      let minX = n, minY = n, maxX = -1, maxY = -1
      for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
          const k = (y * n + x) * 4
          const d = Math.max(Math.abs(data[k] - bg[0]), Math.abs(data[k + 1] - bg[1]), Math.abs(data[k + 2] - bg[2]))
          max = Math.max(max, d)
          if (d <= 6) continue
          count++
          minX = Math.min(minX, x)
          minY = Math.min(minY, y)
          maxX = Math.max(maxX, x)
          maxY = Math.max(maxY, y)
        }
      }
      const diff: number[] = []
      for (const s of svgs) {
        ctx.fillStyle = `rgb(${bg.join(',')})`
        ctx.fillRect(0, 0, n, n)
        const side = 24 * g.unit
        ctx.drawImage(await load(s.url), g.px - s.hot[0] * g.unit - x0, g.py - s.hot[1] * g.unit - y0, side, side)
        const e = ctx.getImageData(0, 0, n, n).data
        let sum = 0
        for (let k = 0; k < e.length; k += 4) sum += Math.abs(e[k] - data[k])
        // 只按光标大小的区域平均，不让大片灰底冲淡差别
        diff.push(sum / (side * side))
      }
      return { count, max, box: { x: x0 + minX, y: y0 + minY, w: maxX - minX + 1, h: maxY - minY + 1 }, diff }
    },
    { png, g, svgs }
  )
}

test('预览：每个时刻画出对应样式，自定义图像的热点和尺寸正确，隐藏段没有光标', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(90000)
  const page = await openEditor(newRecording())
  const g = await prepare(page)

  for (let i = 0; i < VECTOR.length; i++) {
    const r = await inspect(page, await shot(page, at(i)), g, VECTOR)
    const best = r.diff.indexOf(Math.min(...r.diff))
    process.stdout.write(`${VECTOR[i]}: diff ${r.diff[i].toFixed(1)}, next ${Math.min(...r.diff.filter((_, j) => j !== i)).toFixed(1)}\n`)
    expect(VECTOR[best], `t=${at(i)}`).toBe(VECTOR[i])
    expect(r.diff[i], VECTOR[i]).toBeLessThan(12)
  }

  // 自定义图像是纯色块：包围盒就是它的位置和大小
  const c = await inspect(page, await shot(page, CUSTOM_AT), g)
  expect(Math.abs(c.box.x - (g.px - CUSTOM.hx * g.unit))).toBeLessThanOrEqual(1.5)
  expect(Math.abs(c.box.y - (g.py - CUSTOM.hy * g.unit))).toBeLessThanOrEqual(1.5)
  expect(Math.abs(c.box.w - CUSTOM.w * g.unit)).toBeLessThanOrEqual(2)
  expect(Math.abs(c.box.h - CUSTOM.h * g.unit)).toBeLessThanOrEqual(2)

  // 应用隐藏：先关掉静止隐藏，保证这段空白只来自应用隐藏
  await store(page, (s) => s.setCursor({ hideWhenIdle: false }))
  expect((await inspect(page, await shot(page, (HIDDEN.from + HIDDEN.to) / 2), g)).count).toBe(0)
  expect((await inspect(page, await shot(page, HIDDEN.to + 0.2), g)).count).toBeGreaterThan(50)
})

test('静止时隐藏光标：新工程默认开，开关改变画面并保存；旧工程默认关', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(90000)
  const dir = newRecording()
  const page = await openEditor(dir)
  const g = await prepare(page)
  const sw = page.getByRole('switch', { name: '静止时隐藏光标' })
  await expect(sw).toHaveAttribute('aria-checked', 'true')
  const full = await inspect(page, await shot(page, CUSTOM_AT), g)
  const fading = await inspect(page, await shot(page, 3.75), g)
  expect(fading.count).toBeGreaterThan(0)
  expect(fading.max).toBeLessThan(full.max * 0.8)
  expect((await inspect(page, await shot(page, 4.0), g)).count).toBe(0)

  await store(page, (s) => s.save())
  await sw.click()
  await expect(sw).toHaveAttribute('aria-checked', 'false')
  expect(await store(page, (s) => s.dirty)).toBe(true)
  const off = await inspect(page, await shot(page, 4.0), g)
  expect(off.count).toBe(full.count)
  await store(page, (s) => s.save())
  const file = join(dir, 'project.json')
  const saved = JSON.parse(readFileSync(file, 'utf8')) as { cursor: Record<string, unknown> }
  expect(saved.cursor.hideWhenIdle).toBe(false)

  // 旧工程：去掉这个字段后打开，开关为关，画面和关掉时一样
  delete saved.cursor.hideWhenIdle
  writeFileSync(file, JSON.stringify(saved))
  const old = await openEditor(dir)
  await expect(old.getByRole('switch', { name: '静止时隐藏光标' }).last()).toHaveAttribute('aria-checked', 'false')
  const g2 = await prepare(old)
  expect((await inspect(old, await shot(old, 4.0), g2)).count).toBe(full.count)
})

test('坏的自定义 PNG：画箭头并记一条日志', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  const dir = newRecording()
  const file = join(dir, 'cursor.jsonl')
  // 保留签名和 IHDR（能通过解析时的检查），后面换成垃圾数据
  const head = Buffer.from(CUSTOM.png, 'base64').subarray(0, 33)
  const broken = Buffer.concat([head, Buffer.alloc(27, 0x5a)]).toString('base64')
  writeFileSync(file, readFileSync(file, 'utf8').replace(CUSTOM.png, broken))
  const page = await openEditor(dir)
  const g = await prepare(page)
  const r = await inspect(page, await shot(page, CUSTOM_AT), g, VECTOR)
  expect(r.diff.indexOf(Math.min(...r.diff))).toBe(0)
  const log = join(logDir, 'main.log')
  await expect.poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : '')).toContain('cursor images failed to decode, drawing arrow instead: 11')
})

test('预览与导出的光标一致；导出各样式的拼图', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(180000)
  const dir = newRecording()
  const page = await openEditor(dir)
  const g = await prepare(page)
  await store(page, (s) => s.save())
  // 3.75 是淡出中途，4.0 已淡出
  const times = [...VECTOR.map((_, i) => Math.round(at(i) * 60) / 60), CUSTOM_AT, 3.75, 4.0]
  const previews: string[] = []
  for (const t of times) previews.push(await shot(page, t))

  await first.goto(`file://${PAGE}?harness=export&dir=${encodeURIComponent(dir)}`)
  await expect(first.locator('#status')).toHaveText('ready', { timeout: 20000 })
  const out = join(tmp, 'cursor.mp4')
  const exported = await first.evaluate(
    async ({ out, times }) => {
      const h = (window as unknown as { __exportHarness: { run(o: string): Promise<unknown>; compare(o: string, t: number[]): Promise<{ exportedPng: string; meanAbsDiff: number }[]> } }).__exportHarness
      await h.run(out)
      return h.compare(out, times)
    },
    { out, times }
  )
  cpSync(out, join(RESULTS, 'cursor.mp4'))

  // 逐时刻比较光标周围：导出帧缩到预览尺寸后与预览画布的差
  const diffs = await first.evaluate(
    async ({ pairs, g }) => {
      const half = Math.ceil(28 * g.unit)
      const crop = async (src: string, w: number, h: number): Promise<Uint8ClampedArray> => {
        const img = new Image()
        img.src = src
        await img.decode()
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        const ctx = c.getContext('2d') as CanvasRenderingContext2D
        ctx.imageSmoothingQuality = 'high'
        ctx.drawImage(img, 0, 0, w, h)
        return ctx.getImageData(Math.round(g.px) - half, Math.round(g.py) - half, half * 2, half * 2).data
      }
      const out: number[] = []
      for (const [preview, exp] of pairs) {
        const img = new Image()
        img.src = preview
        await img.decode()
        const a = await crop(preview, img.width, img.height)
        const b = await crop(exp, img.width, img.height)
        let sum = 0
        for (let k = 0; k < a.length; k += 4) sum += Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2])
        out.push(sum / ((a.length / 4) * 3))
      }
      return out
    },
    { pairs: previews.map((p, i) => [p, exported[i].exportedPng]), g }
  )
  process.stdout.write(`preview vs export (cursor area): ${diffs.map((d, i) => `${times[i].toFixed(2)}=${d.toFixed(2)}`).join(' ')}\n`)
  for (let i = 0; i < times.length; i++) expect(diffs[i], `t=${times[i]}`).toBeLessThan(3)

  // 成片里的 11 种矢量光标（含箭头）和自定义图像
  const tiles = [...VECTOR, 'custom']
  const gallery = await first.evaluate(
    async ({ frames, names }) => {
      const tile = 240
      const c = document.createElement('canvas')
      c.width = tile * 4
      c.height = tile * 3
      const ctx = c.getContext('2d') as CanvasRenderingContext2D
      for (let i = 0; i < names.length; i++) {
        const img = new Image()
        img.src = frames[i]
        await img.decode()
        // 静止位置在画面正中
        const side = 80
        const x = (i % 4) * tile
        const y = Math.floor(i / 4) * tile
        ctx.drawImage(img, img.width / 2 - side / 2, img.height / 2 - side / 2, side, side, x, y, tile, tile)
        ctx.fillStyle = '#fff'
        ctx.font = '16px sans-serif'
        ctx.fillText(names[i], x + 8, y + 22)
      }
      return c.toDataURL('image/png')
    },
    { frames: exported.slice(0, tiles.length).map((e) => e.exportedPng), names: tiles }
  )
  writeFileSync(join(RESULTS, 'gallery.png'), Buffer.from(gallery.split(',')[1], 'base64'))
  await first.goto(`file://${PAGE}`)
})

test('检查器截图：两种布局 × 浅色深色 × 中英文', async () => {
  test.setTimeout(120000)
  const dir = newRecording()
  let checked = 0
  const skipped = new Set<string>()
  for (const lang of ['zh', 'en'] as const) {
    // 1260×780 是两栏布局的最小尺寸
    for (const [w, h] of [[1440, 900], [1260, 780], [1100, 700]] as const) {
      const page = await openEditor(dir, w, h)
      // 屏幕比要求的尺寸小时（如 1024×768 的 CI 机器），系统会把窗口压小：这一档测不了
      const actual = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }))
      if (actual.w < w || actual.h < h) {
        skipped.add(`${w}×${h}（窗口只有 ${actual.w}×${actual.h}）`)
        await closeEditors()
        continue
      }
      checked++
      // 按实际渲染出的布局决定要不要先点「光标」分页
      const compact = (await page.locator('[data-compact="true"]').count()) > 0
      expect(compact).toBe(w < 1260 || h < 780)
      await page.evaluate((l) => (window as unknown as { api: { lang: { set(l: string): Promise<unknown> } } }).api.lang.set(l), lang)
      if (compact) await page.getByRole('radio', { name: lang === 'zh' ? '光标' : 'Cursor', exact: true }).click()
      const name = lang === 'zh' ? '静止时隐藏光标' : 'Hide cursor when idle'
      const sw = page.getByRole('switch', { name })
      await expect(sw).toBeVisible()
      const label = page.getByText(name, { exact: true })
      // 标签单行、开关在窗口内
      expect((await label.boundingBox())!.height).toBeLessThan(24)
      const box = (await sw.boundingBox())!
      expect(box.width).toBe(34)
      expect(box.y + box.height).toBeLessThanOrEqual(h)
      // 基准布局的右栏高度固定：内容不能被裁掉
      if (!compact) expect(await page.locator('.frame-box').evaluate((e) => e.scrollHeight - e.clientHeight)).toBeLessThanOrEqual(0)
      for (const theme of ['light', 'dark'] as const) {
        await app.evaluate(({ nativeTheme }, t) => {
          nativeTheme.themeSource = t
        }, theme)
        await page.emulateMedia({ colorScheme: theme })
        await page.waitForTimeout(500)
        await page.screenshot({ path: join(RESULTS, `inspector-${w}x${h}-${theme}-${lang}.png`) })
      }
      await closeEditors()
    }
  }
  const reason = `屏幕小于要求的窗口尺寸：${[...skipped].join('、')}`
  if (skipped.size > 0) process.stdout.write(`检查器截图跳过：${reason}\n`)
  test.skip(checked === 0, reason)
})
