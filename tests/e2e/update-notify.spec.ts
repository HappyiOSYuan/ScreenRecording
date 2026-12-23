// 系统通知和应用更新在真实主进程里的接线。通知只记录不弹；更新只对临时目录里的假应用做。
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { APP_ID } from '../../src/shared/app'
import type { Api } from '../../src/preload/index.d'
import { makeFakeApp, makeFeed } from '../fixtures/fakeApp.mjs'
import { isolatedLogEnv, isolatedUserData, noGpu, NO_GPU_REASON } from './userData'

const APP_ROOT = join(__dirname, '../..')
const FAKE = join(__dirname, '../fixtures/fake-recorder.mjs')

let app: ElectronApplication
let tmp: string
let notifyLog: string

async function launch(env: Record<string, string>): Promise<void> {
  const logEnv = isolatedLogEnv()
  notifyLog = logEnv['SCREENRECORDING_TEST_NOTIFY_LOG']
  app = await electron.launch({
    args: [APP_ROOT, ...isolatedUserData()],
    env: {
      ...process.env,
      ...logEnv,
      SCREENRECORDING_RECORDINGS_ROOT: join(tmp, 'rec'),
      SCREENRECORDING_RECORDER_BIN: FAKE,
      FAKE_RECORDER_MODE: 'normal',
      SCREENRECORDING_TEST_CLOSE_CHOICE: 'save',
      ...env
    }
  })
}

test.beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'sr-notify-e2e-'))
})

test.afterEach(async () => {
  await app?.close().catch(() => undefined)
  rmSync(tmp, { recursive: true, force: true })
})

async function viewPage(view: string): Promise<Page> {
  await expect.poll(() => app.windows().some((p) => p.url().includes(`view=${view}`)), { timeout: 20000 }).toBe(true)
  return app.windows().find((p) => p.url().includes(`view=${view}`)) as Page
}

async function record(hud: Page): Promise<void> {
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  await expect(hud.locator('#state')).toHaveText('recording', { timeout: 20000 })
}

async function recordToEditor(): Promise<{ hud: Page; editor: Page }> {
  const hud = await viewPage('hud')
  await record(hud)
  await hud.locator('#stop-btn').click()
  const editor = await viewPage('editor')
  await expect(editor.locator('#export-btn')).toBeEnabled({ timeout: 20000 })
  return { hud, editor }
}

const notes = (): { kind: string; title: string; body: string }[] =>
  existsSync(notifyLog) ? readFileSync(notifyLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []

/** 测试机上本应用不一定在前台：直接规定编辑器窗口算不算在前台 */
const setEditorFocus = (focused: boolean): Promise<void> =>
  app.evaluate(({ BrowserWindow }, value) => {
    for (const w of BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('view=editor')) w.isFocused = () => value
  }, focused)

async function exportOnce(editor: Page): Promise<void> {
  await editor.locator('#export-btn').click()
  await editor.getByTestId('export-start').click()
  await expect(editor.getByTestId('export-dialog')).toHaveAttribute('data-phase', 'done', { timeout: 45000 })
}

test('导出完成：编辑器不在前台记一条通知，在前台不记；渲染进程不能上报别的路径', async () => {
  test.skip(noGpu(), NO_GPU_REASON)
  test.setTimeout(120000)
  mkdirSync(join(tmp, 'out'))
  await launch({ SCREENRECORDING_EXPORT_DIR: join(tmp, 'out') })
  const { editor } = await recordToEditor()
  await setEditorFocus(false)
  await editor.evaluate(() => (window as unknown as { api: Api }).api.export.report('/etc/passwd', true))
  expect(notes()).toEqual([])
  await exportOnce(editor)
  await expect.poll(() => notes().length).toBe(1)
  expect(notes()[0]).toMatchObject({ kind: 'export-done', title: '导出完成' })
  expect(notes()[0].body).toMatch(/\.mp4$/)
  await editor.getByTestId('export-finish').click()
  await setEditorFocus(true)
  await exportOnce(editor)
  await editor.waitForTimeout(500)
  expect(notes()).toHaveLength(1)
})

test('录制意外中断记一条通知，点它显示控制条；正常停止不记', async () => {
  test.setTimeout(60000)
  await launch({ FAKE_RECORDER_MODE: 'crash', FAKE_RECORDER_CRASH_AFTER_MS: '1500' })
  const hud = await viewPage('hud')
  await expect(hud.locator('#record-btn')).toBeEnabled({ timeout: 20000 })
  await hud.locator('#record-btn').click()
  await expect.poll(() => notes().length, { timeout: 20000 }).toBe(1)
  expect(notes()[0]).toMatchObject({ kind: 'recording-interrupted', title: '录制意外中断' })
  const visible = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes('view=hud'))!
    w.hide()
    ;(globalThis as unknown as { __testNotifications: { click(): void }[] }).__testNotifications[0].click()
    return w.isVisible()
  })
  expect(visible).toBe(true)
  await expect(hud.locator('#error-message')).toBeVisible()

  await app.close()
  await launch({})
  await recordToEditor()
  expect(notes()).toEqual([])
})

test('更新：录制中拒绝；未保存时取消关闭就放弃安装，之后普通退出只安装、不重启', async () => {
  test.skip(process.platform !== 'darwin', '替换应用的流程只有 mac 走这里')
  test.setTimeout(90000)
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
  mkdirSync(join(tmp, 'installed'))
  mkdirSync(join(tmp, 'build'))
  const bundle = makeFakeApp(join(tmp, 'installed'), { version: '1.0.0', bundleId: APP_ID })
  makeFeed(join(tmp, 'feed'), makeFakeApp(join(tmp, 'build'), { version: '9.9.9', bundleId: APP_ID }), { version: '9.9.9', arch })
  await launch({
    SCREENRECORDING_UPDATE_FEED: join(tmp, 'feed'),
    SCREENRECORDING_UPDATE_BUNDLE: bundle,
    SCREENRECORDING_UPDATE_DIR: join(tmp, 'downloads'),
    SCREENRECORDING_UPDATE_TRASH: join(tmp, 'trash'),
    SCREENRECORDING_TEST_CLOSE_CHOICE: 'cancel'
  })
  const hud = await viewPage('hud')
  const state = (): Promise<string> => hud.evaluate(async () => (await (window as unknown as { api: Api }).api.update.getState()).state.kind)
  const install = (): Promise<unknown> => hud.evaluate(() => (window as unknown as { api: Api }).api.update.install())
  await hud.evaluate(() => (window as unknown as { api: Api }).api.update.check())
  await expect.poll(state, { timeout: 20000 }).toBe('ready')
  // 手动检查不弹「发现新版本」
  expect(notes()).toEqual([])

  await record(hud)
  expect(await install()).toMatchObject({ ok: false, busy: true })
  await hud.locator('#stop-btn').click()
  const editor = await viewPage('editor')
  await expect(editor.locator('#export-btn')).toBeEnabled({ timeout: 20000 })

  // 新录制还没保存：关闭时询问，选取消
  expect(await install()).toEqual({ ok: true })
  await editor.waitForTimeout(1000)
  expect(editor.isClosed()).toBe(false)
  expect(existsSync(join(tmp, 'downloads', '9.9.9', 'install.sh'))).toBe(false)

  await app.evaluate(() => {
    process.env['SCREENRECORDING_TEST_CLOSE_CHOICE'] = 'save'
  })
  await app.close()
  const log = join(tmp, 'downloads', '9.9.9', 'install.log')
  await expect.poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 20000 }).toContain('updated')
  const script = readFileSync(join(tmp, 'downloads', '9.9.9', 'install.sh'), 'utf8')
  expect(script).toContain('reopen() { :; }')
  expect(readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8')).toContain('<string>9.9.9</string>')
})
