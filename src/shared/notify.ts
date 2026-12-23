// 系统通知：主进程与页面共用的类型和默认值。
export interface NotifyPrefs {
  /** 导出完成或失败（编辑器窗口不在前台时） */
  exportDone: boolean
  /** 发现新版本 */
  newVersion: boolean
  /** 录制意外中断 */
  recordingInterrupted: boolean
}

export const DEFAULT_NOTIFY_PREFS: NotifyPrefs = {
  exportDone: true,
  newVersion: true,
  recordingInterrupted: true
}

export interface NotifySnapshot {
  prefs: NotifyPrefs
  /** 系统是否支持通知 */
  supported: boolean
  /** 最近一次弹通知失败的原因，没有为空 */
  lastError: string
}
