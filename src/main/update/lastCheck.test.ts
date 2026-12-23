import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { feedUrl, Updater, type UpdaterHost } from './Updater'
import { parseLastCheckedAt } from './updateLogic'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sr-last-'))
  mkdirSync(join(dir, 'feed'))
  const yml = 'version: 1.0.0\nfiles:\n  - url: ScreenRecording-1.0.0-arm64.zip\n    sha512: AAAA\n    size: 10\npath: ScreenRecording-1.0.0-arm64.zip\nsha512: AAAA\n'
  writeFileSync(join(dir, 'feed', 'latest-mac.yml'), yml)
  writeFileSync(join(dir, 'feed', 'latest.yml'), yml)
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const host = (feed = join(dir, 'feed')): UpdaterHost => ({
  feed: feedUrl(feed),
  fetch,
  platform: 'darwin',
  arch: 'arm64',
  version: '1.0.0',
  appName: 'ScreenRecording',
  bundleId: 'test',
  enabled: true,
  bundlePath: null,
  installDir: dir,
  downloadDir: join(dir, 'downloads'),
  trashDir: join(dir, 'trash'),
  prefsFile: join(dir, 'update-prefs.json'),
  stateFile: join(dir, 'update-state.json'),
  pid: 1,
  relaunchArgs: [],
  busy: () => null,
  quit: vi.fn(),
  openExternal: vi.fn(),
  push: vi.fn(),
  announce: vi.fn(),
  warn: vi.fn()
})
const restored = (): number => new Updater(host()).snapshot().lastCheckedAt

describe('上次检查时间', () => {
  it('只认不晚于现在的有限数', () => {
    expect(parseLastCheckedAt('{"lastCheckedAt":500}', 1000)).toBe(500)
    for (const raw of ['', '{', 'null', '[]', '{}', '{"lastCheckedAt":"500"}', '{"lastCheckedAt":1e999}', '{"lastCheckedAt":-1}', '{"lastCheckedAt":1001}'])
      expect(parseLastCheckedAt(raw, 1000), raw).toBe(0)
  })

  it('没有文件或文件损坏时当作没检查过', () => {
    expect(restored()).toBe(0)
    writeFileSync(join(dir, 'update-state.json'), '{"lastCheckedAt":17')
    expect(restored()).toBe(0)
  })

  it('检查成功后存下，下次启动读回；不写进用户设置', async () => {
    const first = new Updater(host())
    await first.check()
    expect(first.snapshot().state).toMatchObject({ kind: 'up-to-date' })
    const at = first.snapshot().lastCheckedAt
    expect(at).toBeGreaterThan(0)
    expect(JSON.parse(readFileSync(join(dir, 'update-state.json'), 'utf8'))).toEqual({ lastCheckedAt: at })
    expect(restored()).toBe(at)
    expect(() => readFileSync(join(dir, 'update-prefs.json'))).toThrow()
  })

  it('检查失败不改', async () => {
    writeFileSync(join(dir, 'update-state.json'), '{"lastCheckedAt":500}')
    const updater = new Updater(host(join(dir, 'missing')))
    await updater.check()
    expect(updater.snapshot().state.kind).toBe('error')
    expect(restored()).toBe(500)
  })
})
