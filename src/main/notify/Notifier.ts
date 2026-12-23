// 系统通知：设置、三类通知的文字和点击动作。弹通知这一步由外面给（测试里只记录）。
import { readFileSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { t } from '../../shared/i18n/core'
import { DEFAULT_NOTIFY_PREFS, type NotifyPrefs, type NotifySnapshot } from '../../shared/notify'
import { mergeNotifyPrefs, shouldNotifyExport, shouldNotifyVersion } from './notifyLogic'

export interface Note {
  kind: 'export-done' | 'export-failed' | 'update' | 'recording-interrupted'
  title: string
  body: string
}

export interface NotifierHost {
  /** userData 目录 */
  dir: string
  supported(): boolean
  /** 弹出一条通知；failed 在系统拒绝时调用 */
  show(note: Note, click: () => void, failed: (error: string) => void): void
  push(snapshot: NotifySnapshot): void
  /** 在访达 / 资源管理器里显示文件 */
  reveal(path: string): void
  openUpdate(): void
  showHud(): void
}

export class Notifier {
  private prefs: NotifyPrefs
  /** 已经弹过通知的最新版本 */
  private notified = ''
  private lastError = ''
  private readonly prefsFile: string
  private readonly stateFile: string

  constructor(private readonly host: NotifierHost) {
    this.prefsFile = join(host.dir, 'notify-prefs.json')
    this.stateFile = join(host.dir, 'notify-state.json')
    this.prefs = mergeNotifyPrefs(DEFAULT_NOTIFY_PREFS, this.read(this.prefsFile))
    const state = this.read(this.stateFile) as { notifiedVersion?: unknown } | null
    if (typeof state?.notifiedVersion === 'string') this.notified = state.notifiedVersion
  }

  private read(file: string): unknown {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return null
    }
  }

  private write(file: string, value: unknown): void {
    try {
      writeFileSync(file, JSON.stringify(value, null, 2))
    } catch {
      // 只是不持久
    }
  }

  snapshot(): NotifySnapshot {
    return { prefs: this.prefs, supported: this.host.supported(), lastError: this.lastError }
  }

  setPrefs(patch: unknown): NotifyPrefs {
    this.prefs = mergeNotifyPrefs(this.prefs, patch)
    this.write(this.prefsFile, this.prefs)
    this.host.push(this.snapshot())
    return this.prefs
  }

  private show(note: Note, click: () => void): void {
    if (!this.host.supported()) return
    // 只保留最近一次弹通知的结果
    if (this.lastError) {
      this.lastError = ''
      this.host.push(this.snapshot())
    }
    this.host.show(note, click, (error) => {
      this.lastError = error
      this.host.push(this.snapshot())
    })
  }

  exportFinished(r: { path: string; ok: boolean; cancelled: boolean; foreground: boolean; focusEditor: () => void }): void {
    if (!shouldNotifyExport({ prefs: this.prefs, cancelled: r.cancelled, foreground: r.foreground })) return
    const body = basename(r.path)
    if (r.ok) this.show({ kind: 'export-done', title: t('导出完成'), body }, () => this.host.reveal(r.path))
    else this.show({ kind: 'export-failed', title: t('导出失败'), body }, r.focusEditor)
  }

  newVersion(version: string, stage: 'available' | 'ready'): void {
    if (!shouldNotifyVersion({ prefs: this.prefs, version, notified: this.notified })) return
    this.notified = version
    this.write(this.stateFile, { notifiedVersion: version })
    const note: Note = {
      kind: 'update',
      title: t('发现新版本 {version}', { version }),
      body: stage === 'ready' ? t('已下载好，重启即可更新') : t('点击查看更新')
    }
    this.show(note, () => this.host.openUpdate())
  }

  recordingInterrupted(saved: boolean): void {
    if (!this.prefs.recordingInterrupted) return
    const body = saved ? t('已录下的内容已保留，点击查看') : t('点击查看详情')
    this.show({ kind: 'recording-interrupted', title: t('录制意外中断'), body }, () => this.host.showHud())
  }
}
