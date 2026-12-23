// 更新状态 → 界面状态（纯函数）：设置窗口的版本行、更新小窗、菜单里的「有新版本」。
import { isNewer } from './semver'
import type { UpdateSnapshot, UpdateState } from './update'

/** 有可下载或已下载好的新版本时返回版本号：决定菜单项和图标圆点。 */
export function newVersionOf(state: UpdateState): string | null {
  switch (state.kind) {
    case 'available':
    case 'downloading':
    case 'ready':
      return state.version
    case 'error':
      // 下载失败，或查到了新版本但装不了：再次打开小窗看原因
      return state.phase === 'download' || state.errorKind === 'location' ? (state.version ?? null) : null
    default:
      return null
  }
}

/** 菜单用：重新检查的过程中保留原来的结果，免得菜单项和圆点闪一下。 */
export function menuVersion(state: UpdateState, previous: string | null): string | null {
  return state.kind === 'checking' ? previous : newVersionOf(state)
}

export type DialogView =
  | { kind: 'available'; version: string }
  | { kind: 'downloading'; version: string; percent: number | null; bytes: number; total: number; speed: number }
  | { kind: 'ready'; version: string }
  | { kind: 'error'; variant: 'network' | 'verify' | 'permission' | 'dmg' | 'other'; version: string; message: string }

/** 更新小窗显示什么。'keep' = 保持现状（正在重新检查）；null = 没有可显示的，应关闭。 */
export function dialogView(state: UpdateState): DialogView | 'keep' | null {
  if (state.kind === 'checking') return 'keep'
  const version = newVersionOf(state)
  if (version === null) return null
  switch (state.kind) {
    case 'available':
      return { kind: 'available', version }
    case 'downloading': {
      const percent = state.total > 0 ? Math.floor(Math.min(100, Math.max(0, state.percent))) : null
      return { kind: 'downloading', version, percent, bytes: state.bytes, total: state.total, speed: state.speed }
    }
    case 'ready':
      return { kind: 'ready', version }
    case 'error': {
      const variant =
        state.errorKind === 'location' ? (state.reason === 'dmg' ? 'dmg' : 'permission') : state.errorKind
      return { kind: 'error', variant, version, message: state.message }
    }
    default:
      return null
  }
}

export interface VersionRow {
  checking: boolean
  /** 版本号后面的状态标签 */
  pill: { kind: 'latest' } | { kind: 'new'; version: string } | null
  button: 'check' | 'checking' | 'retry' | 'view'
  /** 卡片里的提示条 */
  strip: { kind: 'failed'; network: boolean; message: string } | { kind: 'skipped'; version: string } | null
}

export function versionRow(snap: UpdateSnapshot): VersionRow {
  const { state, current } = snap
  const skipped = snap.prefs.skippedVersion
  const row: VersionRow = { checking: false, pill: null, button: 'check', strip: null }
  if (state.kind === 'checking') return { ...row, checking: true, button: 'checking' }
  const version = newVersionOf(state)
  if (version !== null) return { ...row, pill: { kind: 'new', version }, button: 'view' }
  if (state.kind === 'error') {
    return { ...row, button: 'retry', strip: { kind: 'failed', network: state.errorKind === 'network', message: state.message } }
  }
  if (skipped && isNewer(skipped, current)) return { ...row, strip: { kind: 'skipped', version: skipped } }
  if (state.kind === 'up-to-date') return { ...row, pill: { kind: 'latest' } }
  return row
}

export type CheckedAt = { kind: 'never' } | { kind: 'just-now' } | { kind: 'today'; time: string } | { kind: 'date'; date: string; time: string }

/** 「上次检查」的时间：一分钟内算刚刚，当天只给时刻。 */
export function checkedAt(at: number, now: number, locale: string): CheckedAt {
  if (!at) return { kind: 'never' }
  if (now - at < 60_000) return { kind: 'just-now' }
  const d = new Date(at)
  const time = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
  if (d.toDateString() === new Date(now).toDateString()) return { kind: 'today', time }
  return { kind: 'date', date: d.toLocaleDateString(locale, { month: 'short', day: 'numeric' }), time }
}

export function formatBytes(bytes: number): string {
  const n = Math.max(0, bytes)
  if (n < 1024) return `${Math.round(n)} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}
