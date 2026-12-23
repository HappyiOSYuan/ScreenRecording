// 应用更新：主进程与页面共用的类型和默认值。
export type UpdateErrorKind = 'network' | 'verify' | 'location' | 'other'

export type UpdateState =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'up-to-date'; checkedAt: number }
  | { kind: 'available'; version: string }
  | { kind: 'downloading'; version: string; percent: number; bytes: number; total: number; speed: number }
  | { kind: 'ready'; version: string }
  | {
      kind: 'error'
      errorKind: UpdateErrorKind
      /** 当前语言的说明 */
      message: string
      /** 「打开下载页」的地址 */
      fallbackUrl: string
      version?: string
      /** 检查时出错还是下载时出错 */
      phase: 'check' | 'download'
      /** errorKind 为 location 时：磁盘映像 / 目录不可写（mac）、安装目录需要管理员权限（Windows） */
      reason?: 'dmg' | 'dir' | 'admin'
      /** 无法替换的应用（mac）或安装目录（Windows） */
      path?: string
    }

export interface UpdatePrefs {
  /** 启动后和每 6 小时自动检查 */
  autoCheck: boolean
  /** 发现新版本后自动下载 */
  autoDownload: boolean
  /** 退出应用时自动安装已下载的版本 */
  installOnQuit: boolean
  /** 用户选择跳过的版本，空 = 没有 */
  skippedVersion: string
}

export const DEFAULT_UPDATE_PREFS: UpdatePrefs = {
  autoCheck: true,
  autoDownload: true,
  installOnQuit: true,
  skippedVersion: ''
}

/** 最近一次检查到的发布版本 */
export interface UpdateRelease {
  version: string
  /** 发布说明（Markdown） */
  notes: string
  /** 发布时间（ISO），未知为空 */
  date: string
  /** 本机平台更新包的字节数 */
  size: number
}

export interface UpdateSnapshot {
  state: UpdateState
  prefs: UpdatePrefs
  /** 当前版本 */
  current: string
  /** false：开发版且没有指定测试更新源，什么都不检查 */
  enabled: boolean
  /** 最近一次自动检查失败的原因，成功为空（自动检查失败不进入 error 状态） */
  lastCheckError: string
  release: UpdateRelease | null
  /** 最近一次检查成功的时刻（毫秒），没有为 0 */
  lastCheckedAt: number
}

/** install() 的结果：busy = 正在录制或导出 */
export type UpdateInstallResult = { ok: true } | { ok: false; busy?: boolean; message: string }
