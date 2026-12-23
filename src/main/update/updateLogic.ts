// 更新器的纯逻辑：版本比较、设置合并、安装位置检查、签名判断、替换脚本、退出时是否安装。
// 不依赖 electron。
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { t } from '../../shared/i18n/core'
import { compareSemver, isNewer, parseSemver } from '../../shared/semver'
import { DEFAULT_UPDATE_PREFS, type UpdateErrorKind, type UpdatePrefs } from '../../shared/update'

// ---- 版本 ----

export { compareSemver, isNewer, parseSemver }

// ---- 设置 ----

/** 保存的设置叠在 base 上：缺失或类型不对的项保持原值。 */
export function mergeUpdatePrefs(base: UpdatePrefs, raw: unknown): UpdatePrefs {
  const next = { ...base }
  if (!raw || typeof raw !== 'object') return next
  const r = raw as Record<string, unknown>
  for (const key of Object.keys(DEFAULT_UPDATE_PREFS) as (keyof UpdatePrefs)[]) {
    if (typeof r[key] === typeof DEFAULT_UPDATE_PREFS[key]) Object.assign(next, { [key]: r[key] })
  }
  return next
}

// ---- 错误与访问范围 ----

export class UpdateError extends Error {
  readonly errorKind: UpdateErrorKind
  /** 按当前语言生成说明（切换语言后重新取） */
  readonly say: () => string
  readonly extra: { reason?: 'dmg' | 'dir' | 'admin'; path?: string }

  constructor(errorKind: UpdateErrorKind, say: () => string, extra: { reason?: 'dmg' | 'dir' | 'admin'; path?: string } = {}) {
    super(say())
    this.errorKind = errorKind
    this.say = say
    this.extra = extra
  }
}

const ALLOWED_HOSTS = [/^api\.github\.com$/, /^github\.com$/, /(^|\.)githubusercontent\.com$/]

/**
 * 只允许访问 GitHub（https）。feed 是测试用的本地更新源（只有未打包时才会传进来）：此时只允许访问它之下的地址。
 */
export function assertAllowed(url: string, feed: string | null): void {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    throw new UpdateError('other', () => t('更新信息里的地址无效'))
  }
  if (feed ? u.href.startsWith(new URL(feed).href) : u.protocol === 'https:' && ALLOWED_HOSTS.some((re) => re.test(u.hostname))) return
  throw new UpdateError('other', () => t('不允许访问 {host}', { host: u.hostname }))
}

/** electron-updater（Windows）抛出的错误归类。 */
export function classifyWinError(message: string): 'location' | 'verify' | 'network' | 'other' {
  if (/EPERM|EACCES/.test(message)) return 'location'
  if (/sha512|sha2|checksum/i.test(message)) return 'verify'
  if (/ENOTFOUND|ECONN|ETIMEDOUT|net::|socket|network/i.test(message)) return 'network'
  return 'other'
}

// ---- 校验 ----

/** 文件的 sha512（base64，与 yml 里的写法一致）。 */
export function sha512File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha512')
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('base64')))
  })
}

/** XML Info.plist 里的字符串值。 */
export function plistString(xml: string, key: string): string | null {
  const esc = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const m = new RegExp(`<key>${esc}</key>\\s*<string>([^<]*)</string>`).exec(xml)
  return m ? m[1] : null
}

/** `codesign -d --verbose=2 -r-` 的输出（stdout + stderr）→ 是否 ad-hoc、designated requirement。 */
export function parseSignature(output: string): { adhoc: boolean; requirement: string | null } {
  const adhoc = /^Signature=adhoc$/m.test(output)
  const requirement = /^(?:# )?designated => (.+)$/m.exec(output)?.[1]?.trim() ?? null
  return { adhoc, requirement }
}

/**
 * 新包必须满足的 requirement：当前应用是证书签名时取它的 designated requirement；ad-hoc 时不要求（null）。
 * 证书签名却读不出 requirement：按校验失败处理。
 */
export function requiredRequirement(current: { adhoc: boolean; requirement: string | null }): string | null {
  if (current.adhoc) return null
  if (!current.requirement) throw new UpdateError('verify', () => t('校验失败：无法读取当前应用的签名'))
  return current.requirement
}

// ---- 安装位置 ----

/** `/X/A.app/Contents/MacOS/A` → `/X/A.app`；不在 .app 里返回 null。 */
export function appBundleFromExe(exe: string): string | null {
  const i = exe.indexOf('.app/Contents/')
  return i < 0 ? null : exe.slice(0, i + 4)
}

export type LocationCheck = { ok: true } | { ok: false; code: 'dmg' | 'dir'; say: () => string }

/** 正在运行的 .app 能否原地替换。canWrite(dir) 回答它所在的文件夹能否写。 */
export function checkReplaceLocation(bundle: string | null, canWrite: (dir: string) => boolean): LocationCheck {
  if (!bundle) return { ok: false, code: 'dir', say: () => t('不是从应用包里运行的') }
  if (bundle.startsWith('/Volumes/')) {
    return { ok: false, code: 'dmg', say: () => t('应用在磁盘映像或外接磁盘上，请先拖到「应用程序」文件夹') }
  }
  if (bundle.includes('/AppTranslocation/')) {
    return { ok: false, code: 'dmg', say: () => t('应用被系统隔离运行，请先把它拖到「应用程序」文件夹再打开') }
  }
  const parent = bundle.slice(0, bundle.lastIndexOf('/')) || '/'
  if (!canWrite(parent)) return { ok: false, code: 'dir', say: () => t('无法写入应用所在位置') }
  return { ok: true }
}

// ---- 安装时机 ----

/**
 * 在 will-quit 时问（窗口都已关闭、退出不会再被拦下）：
 * 'relaunch' 用户点了「重启更新」；'quiet' 退出时自动安装；null 不安装。
 */
export function installAtQuit(s: { requested: boolean; started: boolean; ready: boolean; onQuit: boolean; busy: boolean }): 'relaunch' | 'quiet' | null {
  if (s.started || !s.ready) return null
  if (s.requested) return 'relaunch'
  return s.onQuit && !s.busy ? 'quiet' : null
}

// ---- 替换脚本 ----

/** /bin/sh 的单引号转义。 */
export const shQuote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`

export interface InstallScriptInput {
  pid: number
  /** 正在运行的应用，原地替换 */
  oldApp: string
  /** 已校验的新应用（解压在临时目录） */
  newApp: string
  /** 旧版去处（废纸篓里的名字） */
  trashApp: string
  /** 换好后重新打开（退出时自动安装不打开） */
  relaunch: boolean
  /** 传给重新打开的应用的参数 */
  openArgs: string[]
  logFile: string
  /** 新应用必须满足的 designated requirement；null = 当前应用是 ad-hoc，不要求 */
  requirement: string | null
}

/** 等本进程退出后替换应用的 shell 脚本。任何一步失败都让旧版留在原处。 */
export function buildInstallScript(i: InstallScriptInput): string {
  const q = shQuote
  const open = i.relaunch ? `open -n "$OLD"${i.openArgs.length ? ' --args ' + i.openArgs.map(q).join(' ') : ''}` : ':'
  const requirement = i.requirement ? ` ${q('-R=' + i.requirement)}` : ''
  return `#!/bin/sh
# Swaps the app after it quit. Any failure leaves the old app where it was.
PID=${Math.trunc(i.pid)}
OLD=${q(i.oldApp)}
NEW=${q(i.newApp)}
TRASH=${q(i.trashApp)}
STAGE="$OLD.update-new"
LOG=${q(i.logFile)}
log() { echo "$(date '+%H:%M:%S') $*" >> "$LOG"; }
reopen() { ${open}; }
restore() { if [ ! -e "$OLD" ] && [ -e "$TRASH" ]; then mv "$TRASH" "$OLD" && log "old app restored"; fi; }
fail() { log "$1"; restore; rm -rf "$STAGE"; reopen; exit 1; }
trap 'restore; rm -rf "$STAGE"; exit 1' HUP INT TERM
n=0
while kill -0 "$PID" 2>/dev/null; do
  n=$((n+1))
  if [ "$n" -gt 60 ]; then log "old process still running, giving up"; exit 1; fi
  sleep 0.5
done
rm -rf "$STAGE"
ditto "$NEW" "$STAGE" || fail "copying the new app failed"
codesign --verify --deep --strict${requirement} "$STAGE" >> "$LOG" 2>&1 || fail "the new app did not pass the signature check"
mkdir -p "$(dirname "$TRASH")"
if [ -e "$TRASH" ]; then TRASH="\${TRASH%.app} $$.app"; fi
mv "$OLD" "$TRASH" || fail "moving the old app to the trash failed"
[ ! -e "$OLD" ] || fail "the old app is still in place"
mv "$STAGE" "$OLD" || fail "moving the new app into place failed, restoring"
xattr -dr com.apple.quarantine "$OLD" 2>/dev/null
rm -rf "$NEW"
log "updated"
reopen
exit 0
`
}

/** 废纸篓里的名字带时间戳：应用读不了废纸篓时无法先查重名。 */
export function trashName(appName: string, version: string, now: Date = new Date()): string {
  const p = (n: number): string => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
  return `${appName} ${version} ${stamp}.app`
}

/** 状态文件里的上次检查时间；损坏、不是有限数或晚于现在都当作没检查过（0）。 */
export function parseLastCheckedAt(raw: string, now: number): number {
  try {
    const at: unknown = (JSON.parse(raw) as { lastCheckedAt?: unknown } | null)?.lastCheckedAt
    return typeof at === 'number' && Number.isFinite(at) && at > 0 && at <= now ? at : 0
  } catch {
    return 0
  }
}
