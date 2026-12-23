import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { APP_ID } from '../../shared/app'
import { setLang } from '../../shared/i18n/core'
import { DEFAULT_NOTIFY_PREFS } from '../../shared/notify'
import { Notifier, type Note, type NotifierHost } from './Notifier'
import { mergeNotifyPrefs, shouldNotifyExport, shouldNotifyVersion } from './notifyLogic'

const prefs = DEFAULT_NOTIFY_PREFS

describe('什么时候弹', () => {
  it('导出：前台、取消、关掉开关都不弹', () => {
    expect(shouldNotifyExport({ prefs, cancelled: false, foreground: false })).toBe(true)
    expect(shouldNotifyExport({ prefs, cancelled: false, foreground: true })).toBe(false)
    expect(shouldNotifyExport({ prefs, cancelled: true, foreground: false })).toBe(false)
    expect(shouldNotifyExport({ prefs: { ...prefs, exportDone: false }, cancelled: false, foreground: false })).toBe(false)
  })
  it('新版本：同一版本一次', () => {
    expect(shouldNotifyVersion({ prefs, version: '9.9.9', notified: '' })).toBe(true)
    expect(shouldNotifyVersion({ prefs, version: '9.9.9', notified: '9.9.9' })).toBe(false)
    expect(shouldNotifyVersion({ prefs: { ...prefs, newVersion: false }, version: '1.3.0', notified: '' })).toBe(false)
  })
  it('设置合并', () => {
    expect(mergeNotifyPrefs(prefs, { exportDone: false, newVersion: 'x', junk: true })).toEqual({ ...prefs, exportDone: false })
  })
})

describe('Notifier', () => {
  let dir: string
  let shown: { note: Note; click: () => void }[]
  const host = (): NotifierHost => ({
    dir,
    supported: () => true,
    show: (note, click) => shown.push({ note, click }),
    push: vi.fn(),
    reveal: vi.fn(),
    openUpdate: vi.fn(),
    showHud: vi.fn()
  })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sr-notify-'))
    shown = []
  })
  afterEach(() => {
    setLang('zh')
    rmSync(dir, { recursive: true, force: true })
  })

  it('新版本重启后也不重复；点击发出 openUpdate', () => {
    const h = host()
    new Notifier(h).newVersion('9.9.9', 'ready')
    expect(shown[0].note.body).toBe('已下载好，重启即可更新')
    shown[0].click()
    expect(h.openUpdate).toHaveBeenCalled()
    new Notifier(host()).newVersion('9.9.9', 'available')
    expect(shown).toHaveLength(1)
  })

  it('开关存盘；文字按弹出时的语言', () => {
    const n = new Notifier(host())
    n.setPrefs({ recordingInterrupted: false })
    n.recordingInterrupted(true)
    expect(shown).toHaveLength(0)
    expect(JSON.parse(readFileSync(join(dir, 'notify-prefs.json'), 'utf8'))).toMatchObject({ recordingInterrupted: false })
    expect(new Notifier(host()).snapshot().prefs.recordingInterrupted).toBe(false)
    setLang('en')
    n.exportFinished({ path: '/a/b.mp4', ok: false, cancelled: false, foreground: false, focusEditor: () => undefined })
    expect(shown[0].note).toMatchObject({ title: 'Export failed', body: 'b.mp4' })
  })

  it('点完成通知显示文件，点失败通知回到编辑器', () => {
    const h = host()
    const n = new Notifier(h)
    const focusEditor = vi.fn()
    n.exportFinished({ path: '/a/b.mp4', ok: true, cancelled: false, foreground: false, focusEditor })
    n.exportFinished({ path: '/a/c.mp4', ok: false, cancelled: false, foreground: false, focusEditor })
    shown[0].click()
    shown[1].click()
    expect(h.reveal).toHaveBeenCalledWith('/a/b.mp4')
    expect(focusEditor).toHaveBeenCalledOnce()
  })
})

it('APP_ID 与 electron-builder.yml 的 appId 一致', () => {
  const yml = readFileSync(fileURLToPath(new URL('../../../electron-builder.yml', import.meta.url)), 'utf8')
  expect(/^appId:\s*(\S+)/m.exec(yml)?.[1]).toBe(APP_ID)
})
