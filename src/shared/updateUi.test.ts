import { describe, expect, it } from 'vitest'
import { DEFAULT_UPDATE_PREFS, type UpdateSnapshot, type UpdateState } from './update'
import { checkedAt, dialogView, formatBytes, menuVersion, newVersionOf, versionRow } from './updateUi'

const error = (over: Partial<Extract<UpdateState, { kind: 'error' }>>): UpdateState => ({
  kind: 'error',
  errorKind: 'network',
  message: '原因',
  fallbackUrl: 'https://github.com/x',
  phase: 'download',
  version: '9.9.9',
  ...over
})
const snap = (state: UpdateState, over: Partial<UpdateSnapshot> = {}): UpdateSnapshot => ({
  state,
  prefs: DEFAULT_UPDATE_PREFS,
  current: '1.0.0',
  enabled: true,
  lastCheckError: '',
  release: null,
  lastCheckedAt: 0,
  ...over
})

describe('菜单里的新版本', () => {
  it('可下载、下载中、已下好、下载失败、装不了都算；检查失败不算', () => {
    expect(newVersionOf({ kind: 'available', version: '9.9.9' })).toBe('9.9.9')
    expect(newVersionOf({ kind: 'ready', version: '9.9.9' })).toBe('9.9.9')
    expect(newVersionOf(error({}))).toBe('9.9.9')
    expect(newVersionOf(error({ phase: 'check', errorKind: 'location' }))).toBe('9.9.9')
    expect(newVersionOf(error({ phase: 'check' }))).toBeNull()
    expect(newVersionOf({ kind: 'up-to-date', checkedAt: 1 })).toBeNull()
    expect(newVersionOf({ kind: 'idle' })).toBeNull()
  })
  it('重新检查时保留原结果', () => {
    expect(menuVersion({ kind: 'checking' }, '9.9.9')).toBe('9.9.9')
    expect(menuVersion({ kind: 'up-to-date', checkedAt: 1 }, '9.9.9')).toBeNull()
  })
})

describe('更新小窗', () => {
  it('四种状态与失败的几种画法', () => {
    expect(dialogView({ kind: 'available', version: '9.9.9' })).toMatchObject({ kind: 'available' })
    expect(dialogView({ kind: 'ready', version: '9.9.9' })).toMatchObject({ kind: 'ready' })
    const variant = (s: UpdateState): unknown => (dialogView(s) as { variant?: string }).variant
    expect(variant(error({}))).toBe('network')
    expect(variant(error({ errorKind: 'verify' }))).toBe('verify')
    expect(variant(error({ errorKind: 'location', reason: 'dmg' }))).toBe('dmg')
    expect(variant(error({ errorKind: 'location', reason: 'dir' }))).toBe('permission')
    expect(variant(error({ errorKind: 'location', reason: 'admin' }))).toBe('permission')
    expect(variant(error({ errorKind: 'other' }))).toBe('other')
  })
  it('下载进度：大小未知时没有百分比', () => {
    const base = { kind: 'downloading' as const, version: '9.9.9', bytes: 5, speed: 1 }
    expect(dialogView({ ...base, percent: 62.9, total: 100 })).toMatchObject({ percent: 62 })
    expect(dialogView({ ...base, percent: 0, total: 0 })).toMatchObject({ percent: null })
  })
  it('检查中保持现状，没有新版本时关闭', () => {
    expect(dialogView({ kind: 'checking' })).toBe('keep')
    expect(dialogView({ kind: 'idle' })).toBeNull()
    expect(dialogView({ kind: 'up-to-date', checkedAt: 1 })).toBeNull()
    expect(dialogView(error({ phase: 'check' }))).toBeNull()
  })
})

describe('设置窗口版本行', () => {
  const skipped = { ...DEFAULT_UPDATE_PREFS, skippedVersion: '9.9.9' }
  it('各状态', () => {
    expect(versionRow(snap({ kind: 'idle' }))).toMatchObject({ pill: null, button: 'check', strip: null })
    expect(versionRow(snap({ kind: 'checking' }))).toMatchObject({ checking: true, button: 'checking' })
    expect(versionRow(snap({ kind: 'up-to-date', checkedAt: 1 })).pill).toEqual({ kind: 'latest' })
    expect(versionRow(snap({ kind: 'available', version: '9.9.9' }))).toMatchObject({ button: 'view', pill: { version: '9.9.9' } })
    expect(versionRow(snap(error({ phase: 'check' })))).toMatchObject({ button: 'retry', strip: { kind: 'failed', network: true } })
  })
  it('跳过的版本：比当前新才提示，且不说「已是最新」', () => {
    const s = snap({ kind: 'up-to-date', checkedAt: 1 }, { prefs: skipped })
    expect(versionRow(s)).toMatchObject({ pill: null, strip: { kind: 'skipped', version: '9.9.9' } })
    expect(versionRow({ ...s, current: '10.0.0' }).strip).toBeNull()
  })
})

it('上次检查时间', () => {
  const now = new Date(2026, 11, 22, 15, 0).getTime()
  expect(checkedAt(0, now, 'zh-CN')).toEqual({ kind: 'never' })
  expect(checkedAt(now - 5000, now, 'zh-CN')).toEqual({ kind: 'just-now' })
  expect(checkedAt(new Date(2026, 11, 22, 14, 20).getTime(), now, 'en-US')).toEqual({ kind: 'today', time: '14:20' })
  expect(checkedAt(new Date(2026, 11, 20, 9, 5).getTime(), now, 'en-US')).toEqual({ kind: 'date', date: 'Dec 20', time: '09:05' })
})

it('字节数', () => {
  expect(formatBytes(0)).toBe('0 B')
  expect(formatBytes(2048)).toBe('2 KB')
  expect(formatBytes(48.2 * 1024 * 1024)).toBe('48.2 MB')
})
