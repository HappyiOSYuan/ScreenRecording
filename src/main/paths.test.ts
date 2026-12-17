import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createSessionDir, resolveRecorderBinary, resolveRecordingsRoot, sessionDirName } from './paths'

describe('paths', () => {
  it('会话目录名 YYYY-MM-DD_HH-mm-ss', () => {
    expect(sessionDirName(new Date(2026, 11, 7, 9, 5, 3))).toBe('2026-12-07_09-05-03')
  })

  it('重名加 -2、-3', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sr-paths-'))
    try {
      const now = new Date(2026, 0, 2, 3, 4, 5)
      const a = await createSessionDir(root, now)
      const b = await createSessionDir(root, now)
      const c = await createSessionDir(root, now)
      expect([a, b, c].map((d) => basename(d))).toEqual([
        '2026-01-02_03-04-05',
        '2026-01-02_03-04-05-2',
        '2026-01-02_03-04-05-3'
      ])
      expect(existsSync(c)).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('环境变量覆盖只在未打包时生效', () => {
    const env = { SCREENRECORDING_RECORDINGS_ROOT: '/x/rec', SCREENRECORDING_RECORDER_BIN: '/x/bin' }
    expect(resolveRecordingsRoot(env, false)).toBe('/x/rec')
    expect(resolveRecordingsRoot(env, true, 'darwin')).toBe(join(homedir(), 'Movies', 'ScreenRecording'))
    expect(resolveRecorderBinary('/def', env, false)).toBe('/x/bin')
    expect(resolveRecorderBinary('/def', env, true)).toBe('/def')
  })

  it('Windows：打包后用「视频」文件夹下的 ScreenRecording；开发版仍可被环境变量覆盖', () => {
    const videos = join(tmpdir(), 'Videos')
    expect(resolveRecordingsRoot({}, true, 'win32', videos)).toBe(join(videos, 'ScreenRecording'))
    expect(resolveRecordingsRoot({}, false, 'win32', videos)).toBe(join(videos, 'ScreenRecording'))
    expect(resolveRecordingsRoot({ SCREENRECORDING_RECORDINGS_ROOT: '/x/rec' }, false, 'win32', videos)).toBe('/x/rec')
    expect(resolveRecordingsRoot({ SCREENRECORDING_RECORDINGS_ROOT: '/x/rec' }, true, 'win32', videos)).toBe(
      join(videos, 'ScreenRecording')
    )
  })
})
