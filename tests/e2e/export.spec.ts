import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { isolatedLogEnv, isolatedUserData, noGpu, NO_GPU_REASON } from './userData'

const PAGE = join(__dirname, '../../out/renderer/index.html')
const FIXTURE = join(__dirname, '../fixtures/rec-synthetic')
const RESULTS = join(__dirname, '../../test-results/export')
const MAX_MEAN_DIFF = 3

let app: ElectronApplication
let win: Page
let tmp: string

interface Harness {
  info(): { project: { trim: { start: number; end: number }; zooms: { start: number; end: number }[] }; meta: unknown }
  run(out: string): Promise<{ outputPath: string; frames: number; durationSec: number; elapsedMs: number }>
  runAndAbort(out: string): Promise<string>
  probe(out: string): Promise<{
    width: number
    height: number
    durationSec: number
    hasAudio: boolean
    fps: number
    frames: number
    maxGapSec: number
  }>
  compare(
    out: string,
    times: number[]
  ): Promise<{ t: number; meanAbsDiff: number; exportedPng: string; previewPng: string }[]>
}

test.beforeAll(async () => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-export-'))
  mkdirSync(RESULTS, { recursive: true })
  app = await electron.launch({
    args: [join(__dirname, '../../out/main/index.js'), ...isolatedUserData()],
    env: { ...process.env, ...isolatedLogEnv(), SCREENRECORDING_MEDIA_ROOTS: `${FIXTURE}${delimiter}${tmp}` }
  })
  win = await app.firstWindow()
  win.on('pageerror', (e) => process.stderr.write(`[pageerror] ${e.message}\n`))
  await win.goto(`file://${PAGE}?harness=export&dir=${encodeURIComponent(FIXTURE)}`)
  await expect(win.locator('#status')).toHaveText('ready', { timeout: 20000 })
})

test.afterAll(async () => {
  await app?.close()
  rmSync(tmp, { recursive: true, force: true })
})

// 在渲染进程里调用 harness：fn 的源码被序列化后在页面里执行，所以只能用参数，不能用外部变量。
const call = <A, T>(fn: (h: Harness, a: A) => Promise<T> | T, arg?: A): Promise<T> =>
  win.evaluate(
    ([src, a]) => {
      const h = (window as unknown as { __exportHarness: Harness }).__exportHarness
      return new Function('h', 'a', `return (${src})(h, a)`)(h, a)
    },
    [fn.toString(), arg] as [string, unknown]
  ) as Promise<T>

const out = (name: string): string => join(tmp, name)

test('media:// 拒绝允许目录之外的文件', async () => {
  // 一个确实存在、但不在允许目录里的文件（不存在的路径只会得到 404，测不到 403）
  const outside = process.platform === 'win32' ? join(process.env['SystemRoot'] ?? 'C:\\Windows', 'win.ini') : '/etc/hosts'
  const status = await win.evaluate(async (p) => {
    const r = await fetch(`media://local/${encodeURIComponent(p)}`)
    return r.status
  }, outside)
  expect(status).toBe(403)
  // Range 请求
  const range = await win.evaluate(async (p) => {
    const r = await fetch(`media://local/${encodeURIComponent(p)}`, { headers: { Range: 'bytes=0-99' } })
    return { status: r.status, cr: r.headers.get('content-range'), len: (await r.arrayBuffer()).byteLength }
  }, join(FIXTURE, 'screen.mp4'))
  expect(range.status).toBe(206)
  expect(range.len).toBe(100)
  expect(range.cr).toMatch(/^bytes 0-99\//)
})

test('导出 1080p：时长、尺寸、帧率、音轨，并与预览逐帧一致', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(180000)
  const file = out('export.mp4')
  const info = await call<undefined, ReturnType<Harness['info']>>((h) => h.info())
  const trimDur = info.project.trim.end - info.project.trim.start

  const result = await call<string, Awaited<ReturnType<Harness['run']>>>((h, a) => h.run(a), file)
  const probe = await call<string, Awaited<ReturnType<Harness['probe']>>>((h, a) => h.probe(a), file)
  copyFileSync(file, join(RESULTS, 'export.mp4'))
  writeFileSync(join(RESULTS, 'perf.json'), JSON.stringify({ result, probe }, null, 2))
  process.stdout.write(`export 6s fixture -> ${result.elapsedMs.toFixed(0)} ms, ${result.frames} frames\n`)

  expect(statSync(file).size).toBeGreaterThan(10000)
  expect(probe.width).toBe(1728)
  expect(probe.height).toBe(1080)
  expect(Math.abs(probe.durationSec - trimDur)).toBeLessThanOrEqual(1 / 60 + 0.02)
  expect(probe.frames).toBe(Math.ceil(trimDur * 60))
  expect(Math.abs(probe.fps - 60)).toBeLessThan(0.5)
  expect(probe.hasAudio).toBe(true)

  const zoom = info.project.zooms[0]
  const zoomMid = zoom ? (zoom.start + zoom.end) / 2 : 1
  const times = [0.2, 1.55, 1.75, 2.3, 2.7, zoomMid, 3.5, 4.05, 4.25, 5.5]
  const items = await call<{ f: string; t: number[] }, Awaited<ReturnType<Harness['compare']>>>(
    (h, a) => h.compare(a.f, a.t),
    { f: file, t: times }
  )
  const diffs: number[] = []
  for (const it of items) {
    const tag = it.t.toFixed(3)
    writeFileSync(join(RESULTS, `t${tag}-exported.png`), Buffer.from(it.exportedPng.split(',')[1], 'base64'))
    writeFileSync(join(RESULTS, `t${tag}-preview.png`), Buffer.from(it.previewPng.split(',')[1], 'base64'))
    diffs.push(it.meanAbsDiff)
  }
  process.stdout.write(
    `mean abs diff: ${items.map((i) => `${i.t.toFixed(2)}s=${i.meanAbsDiff.toFixed(3)}`).join(' ')}\n`
  )
  for (const it of items) expect(it.meanAbsDiff, `t=${it.t}`).toBeLessThan(MAX_MEAN_DIFF)
})

test('取消导出后输出文件不存在', async () => {
  test.setTimeout(120000)
  const file = out('aborted.mp4')
  const outcome = await call<string, string>((h, a) => h.runAndAbort(a), file)
  expect(outcome).toBe('AbortError')
  expect(existsSync(file)).toBe(false)
})
