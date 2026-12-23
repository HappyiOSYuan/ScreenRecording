// 系统通知：什么时候弹（纯函数）。
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefs } from '../../shared/notify'

/** 保存的设置叠在 base 上：缺失或类型不对的项保持原值。 */
export function mergeNotifyPrefs(base: NotifyPrefs, raw: unknown): NotifyPrefs {
  const next = { ...base }
  if (!raw || typeof raw !== 'object') return next
  const r = raw as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_NOTIFY_PREFS) as (keyof NotifyPrefs)[]) {
    if (typeof r[key] === 'boolean') next[key] = r[key]
  }
  return next
}

/** 导出结束：用户取消的不弹；发起导出的编辑器窗口在前台时不弹。 */
export function shouldNotifyExport(s: { prefs: NotifyPrefs; cancelled: boolean; foreground: boolean }): boolean {
  return s.prefs.exportDone && !s.cancelled && !s.foreground
}

/** 新版本：同一版本只弹一次（notified 存在磁盘上，重启后也算）。 */
export function shouldNotifyVersion(s: { prefs: NotifyPrefs; version: string; notified: string }): boolean {
  return s.prefs.newVersion && s.version !== s.notified
}
