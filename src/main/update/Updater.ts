// 应用更新的流程：检查 → 下载 → 校验 → 退出后安装。
// 不依赖 electron：运行环境由 UpdaterHost 给（应用里见 ./ipc.ts，全流程测试见 scripts/test-updater.mjs）。
import { spawn } from 'node:child_process'
import { accessSync, chmodSync, constants, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { t } from '../../shared/i18n/core'
import { DEFAULT_UPDATE_PREFS, type UpdateInstallResult, type UpdatePrefs, type UpdateRelease, type UpdateSnapshot, type UpdateState } from '../../shared/update'
import { download, fetchText, type Transport } from './download'
import { currentRequirement, unzip, verifyBundle } from './macBundle'
import {
  buildInstallScript,
  checkReplaceLocation,
  classifyWinError,
  installAtQuit,
  isNewer,
  mergeUpdatePrefs,
  parseSemver,
  sha512File,
  trashName,
  UpdateError,
  parseLastCheckedAt
} from './updateLogic'
import { parseUpdateYml, pickMacZip, type UpdateFile } from './yml'

export const OWNER = 'HappyiOSYuan'
export const REPO = 'ScreenRecording'
export const RELEASES_PAGE = `https://github.com/${OWNER}/${REPO}/releases/latest`
const FIRST_CHECK_MS = 30_000
const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

export interface WinBackend {
  download(onProgress: (bytes: number, total: number) => void): Promise<void>
  cancel(): void
  install(relaunch: boolean): void
}

export interface UpdaterHost extends Transport {
  platform: NodeJS.Platform
  arch: string
  version: string
  appName: string
  bundleId: string
  /** 打包版，或指定了测试更新源 */
  enabled: boolean
  /** mac：正在运行的 .app；null = 不是从应用包运行，不能替换 */
  bundlePath: string | null
  /** Windows：安装目录 */
  installDir: string
  /** 下载和解压用的临时目录 */
  downloadDir: string
  trashDir: string
  prefsFile: string
  /** 运行状态（上次检查时间）；和用户设置分开存 */
  stateFile: string
  pid: number
  relaunchArgs: string[]
  win?: WinBackend
  /** 正在录制（含倒计时）或导出时返回原因 */
  busy(): 'recording' | 'exporting' | null
  /** 请求退出应用（窗口仍可能因为未保存而拦下） */
  quit(): void
  openExternal(url: string): void
  push(snapshot: UpdateSnapshot): void
  /** 自动检查发现了新版本：'ready' 已下载好，'available' 只是发现 */
  announce(version: string, stage: 'available' | 'ready'): void
  warn(message: string): void
}

interface Found extends UpdateRelease {
  htmlUrl: string
  /** mac：本架构的 zip */
  zip: UpdateFile | null
  zipUrl: string
}

const canWrite = (dir: string): boolean => {
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

const isAbort = (e: unknown): boolean => (e as Error | null)?.name === 'AbortError'

export class Updater {
  private state: UpdateState = { kind: 'idle' }
  /** state 是错误时，按当前语言重新生成说明 */
  private sayError: (() => string) | null = null
  private prefs: UpdatePrefs = { ...DEFAULT_UPDATE_PREFS }
  private found: Found | null = null
  private abort: AbortController | null = null
  /** 用户点了「重启更新」，等应用真正退出时开始 */
  private installRequested = false
  private installStarted = false
  private lastCheckError = ''
  private lastCheckedAt = 0
  private lastPush = 0
  /** 自动检查发现、还没告诉用户的版本（下载完或下载失败时告诉） */
  private pendingAnnounce: string | null = null
  /** mac：解压并校验过的新版，以及它必须满足的签名要求 */
  private ready: { app: string; requirement: string | null } | null = null
  private timers: ReturnType<typeof setTimeout>[] = []

  constructor(private readonly host: UpdaterHost) {
    try {
      this.prefs = mergeUpdatePrefs(DEFAULT_UPDATE_PREFS, JSON.parse(readFileSync(host.prefsFile, 'utf8')))
    } catch {
      // 第一次运行或读不了：用默认值
    }
    try {
      // 只用于显示；首次检查和间隔照旧按启动后计时
      this.lastCheckedAt = parseLastCheckedAt(readFileSync(host.stateFile, 'utf8'), Date.now())
    } catch {
      // 没有这个文件：当作没检查过
    }
  }

  private get mac(): boolean {
    return this.host.platform === 'darwin'
  }

  // ---- 状态 ----

  snapshot(): UpdateSnapshot {
    const f = this.found
    return {
      state: this.state.kind === 'error' && this.sayError ? { ...this.state, message: this.sayError() } : this.state,
      prefs: this.prefs,
      current: this.host.version,
      enabled: this.host.enabled,
      lastCheckError: this.lastCheckError,
      release: f ? { version: f.version, notes: f.notes, date: f.date, size: f.size } : null,
      lastCheckedAt: this.lastCheckedAt
    }
  }

  /** 状态、设置或语言变了：告诉页面。下载进度限制频率。 */
  push(force = true): void {
    const now = Date.now()
    if (!force && now - this.lastPush < 100) return
    this.lastPush = now
    this.host.push(this.snapshot())
  }

  private set(state: UpdateState): void {
    this.state = state
    this.push()
  }

  private fail(e: unknown, phase: 'check' | 'download', version?: string): void {
    const fallbackUrl = this.found?.htmlUrl ?? RELEASES_PAGE
    const known = e instanceof UpdateError ? e : null
    const message = e instanceof Error ? e.message : String(e)
    this.host.warn(`update: ${phase} failed: ${message}`)
    this.sayError = known?.say ?? null
    this.set({ kind: 'error', errorKind: known?.errorKind ?? 'other', message, fallbackUrl, version, phase, ...known?.extra })
  }

  // ---- 设置 ----

  setPrefs(patch: unknown): UpdatePrefs {
    this.prefs = mergeUpdatePrefs(this.prefs, patch)
    try {
      writeFileSync(this.host.prefsFile, JSON.stringify(this.prefs, null, 2))
    } catch (e) {
      // i18n-ignore: 日志
      this.host.warn(`update: 保存设置失败：${String(e)}`)
    }
    this.push()
    return this.prefs
  }

  private saveLastCheckedAt(): void {
    try {
      writeFileSync(this.host.stateFile, JSON.stringify({ lastCheckedAt: this.lastCheckedAt }))
    } catch (e) {
      // i18n-ignore: 日志
      this.host.warn(`update: 保存检查时间失败：${String(e)}`)
    }
  }

  // ---- 定时 ----

  start(): void {
    if (!this.host.enabled) return
    this.cleanOldDownloads()
    const scheduled = (): void => {
      if (this.prefs.autoCheck) void this.check(true)
    }
    const first = setTimeout(scheduled, FIRST_CHECK_MS)
    const every = setInterval(scheduled, CHECK_EVERY_MS)
    first.unref?.()
    every.unref?.()
    this.timers = [first, every]
  }

  stop(): void {
    for (const timer of this.timers) clearTimeout(timer)
    this.timers = []
  }

  // ---- 检查 ----

  async check(auto = false): Promise<void> {
    if (!this.host.enabled) return
    if (this.state.kind === 'checking' || this.state.kind === 'downloading' || this.installStarted || this.installRequested) return
    if (this.state.kind === 'ready' && auto) return
    const before = this.state
    this.set({ kind: 'checking' })
    try {
      const found = await this.fetchFound()
      this.lastCheckError = ''
      this.lastCheckedAt = Date.now()
      this.saveLastCheckedAt()
      if (!found) {
        this.set({ kind: 'up-to-date', checkedAt: this.lastCheckedAt })
        return
      }
      this.found = found
      if (before.kind === 'ready' && before.version === found.version) {
        this.set(before)
        return
      }
      if (!isNewer(found.version, this.host.version) || (auto && this.prefs.skippedVersion === found.version)) {
        this.set({ kind: 'up-to-date', checkedAt: this.lastCheckedAt })
        return
      }
      const blocked = this.locationError()
      if (blocked) {
        this.fail(blocked, 'check', found.version)
        if (auto) this.host.announce(found.version, 'available')
        return
      }
      const skipped = this.prefs.skippedVersion === found.version
      const autoDownload = this.prefs.autoDownload && !skipped
      this.set({ kind: 'available', version: found.version })
      if (auto) {
        if (autoDownload) this.pendingAnnounce = found.version
        else this.host.announce(found.version, 'available')
      }
      if (autoDownload) void this.download()
    } catch (e) {
      // 已经下载好的更新不因为这次查不到而作废
      if (!auto && before.kind !== 'ready') {
        this.fail(e, 'check')
        return
      }
      this.lastCheckError = e instanceof Error ? e.message : String(e)
      // i18n-ignore: 日志
      this.host.warn(`update: 检查失败：${this.lastCheckError}`)
      this.set(before)
    }
  }

  /** 最新的发布版本；GitHub 上的版本号不比当前新时返回 null（旧发布没有更新信息文件也不算错）。 */
  private async fetchFound(): Promise<Found | null> {
    const { feed, version: current, arch } = this.host
    const ymlName = this.mac ? 'latest-mac.yml' : 'latest.yml'
    let assets: { name: string; browser_download_url: string }[] = []
    let notes = ''
    let date = ''
    let htmlUrl = RELEASES_PAGE
    if (feed) {
      try {
        const meta = JSON.parse(await fetchText(this.host, new URL('release.json', feed).href)) as { notes?: string; date?: string }
        notes = meta.notes ?? ''
        date = meta.date ?? ''
      } catch {
        // 说明文件可以没有
      }
    } else {
      const text = await fetchText(this.host, `https://api.github.com/repos/${OWNER}/${REPO}/releases/latest`)
      const rel = JSON.parse(text) as {
        tag_name?: string
        body?: string
        published_at?: string
        html_url?: string
        assets?: typeof assets
      }
      if (rel.tag_name && parseSemver(rel.tag_name) && !isNewer(rel.tag_name, current)) return null
      notes = rel.body ?? ''
      date = rel.published_at ?? ''
      htmlUrl = rel.html_url ?? RELEASES_PAGE
      assets = rel.assets ?? []
    }
    const urlOf = (name: string): string =>
      feed ? new URL(encodeURIComponent(name), feed).href : (assets.find((a) => a.name === name)?.browser_download_url ?? '')
    const ymlUrl = urlOf(ymlName)
    if (!ymlUrl) throw new UpdateError('other', () => t('这个版本没有提供 {file}', { file: ymlName }))
    const text = await fetchText(this.host, ymlUrl)
    let yml: ReturnType<typeof parseUpdateYml>
    try {
      yml = parseUpdateYml(text)
    } catch {
      throw new UpdateError('other', () => t('更新信息无法解析'))
    }
    // 版本号会用在临时目录名里
    if (!parseSemver(yml.version)) throw new UpdateError('other', () => t('更新信息无法解析'))
    const base = { version: yml.version, notes, date: date || yml.releaseDate, htmlUrl }
    if (!this.mac) {
      const exe = yml.files.find((f) => f.url.endsWith('.exe'))
      return { ...base, size: exe?.size ?? 0, zip: null, zipUrl: '' }
    }
    const zip = pickMacZip(yml, arch)
    if (!zip) throw new UpdateError('other', () => t('这个版本没有 {arch} 的更新包', { arch }))
    return { ...base, size: zip.size, zip, zipUrl: urlOf(zip.url) }
  }

  // ---- 下载 ----

  async download(): Promise<void> {
    const found = this.found
    if (!found || this.installStarted || this.installRequested) return
    // 检查阶段的错误（位置不对等）要重新检查，不能直接下载
    if (!(this.state.kind === 'available' || (this.state.kind === 'error' && this.state.phase === 'download'))) return
    const abort = new AbortController()
    this.abort = abort
    this.ready = null
    this.set({ kind: 'downloading', version: found.version, percent: 0, bytes: 0, total: found.size, speed: 0 })
    try {
      if (this.mac) await this.downloadMac(found, abort.signal)
      else await this.downloadWin(found)
      abort.signal.throwIfAborted()
      this.set({ kind: 'ready', version: found.version })
      this.announcePending('ready')
    } catch (e) {
      if (isAbort(e) || abort.signal.aborted) {
        this.ready = null
        this.pendingAnnounce = null
        if (this.prefs.skippedVersion === found.version) this.set({ kind: 'up-to-date', checkedAt: Date.now() })
        else this.set({ kind: 'available', version: found.version })
      } else {
        this.fail(e, 'download', found.version)
        this.announcePending('available')
      }
    } finally {
      if (this.abort === abort) this.abort = null
    }
  }

  private announcePending(stage: 'available' | 'ready'): void {
    const version = this.pendingAnnounce
    this.pendingAnnounce = null
    if (version && version === this.found?.version) this.host.announce(version, stage)
  }

  cancel(): void {
    this.abort?.abort()
    this.host.win?.cancel()
  }

  private tracker(version: string): (bytes: number, total: number) => void {
    let lastBytes = 0
    let lastAt = Date.now()
    let speed = 0
    return (bytes, total) => {
      if (this.state.kind !== 'downloading') return
      const now = Date.now()
      if (now - lastAt >= 500) {
        speed = ((bytes - lastBytes) * 1000) / (now - lastAt)
        lastBytes = bytes
        lastAt = now
      }
      const percent = total > 0 ? Math.min(100, (bytes / total) * 100) : 0
      this.state = { kind: 'downloading', version, percent, bytes, total, speed }
      this.push(false)
    }
  }

  private locationError(): UpdateError | null {
    if (this.mac) {
      const bundle = this.host.bundlePath
      const loc = checkReplaceLocation(bundle, canWrite)
      return loc.ok ? null : new UpdateError('location', loc.say, { reason: loc.code, path: bundle ?? undefined })
    }
    return canWrite(this.host.installDir) ? null : this.adminError()
  }

  private adminError(): UpdateError {
    return new UpdateError('location', () => t('没有权限替换安装目录里的应用'), { reason: 'admin', path: this.host.installDir })
  }

  private async downloadMac(found: Found, signal: AbortSignal): Promise<void> {
    const zip = found.zip
    if (!zip) throw new UpdateError('other', () => t('没有可用的更新包'))
    const blocked = this.locationError()
    if (blocked) throw blocked
    const bundle = this.host.bundlePath as string
    const requirement = await currentRequirement(bundle)
    const dir = join(this.host.downloadDir, found.version)
    const unpacked = join(dir, 'unpacked')
    const marker = join(dir, '.verified')
    const newApp = join(unpacked, `${this.host.appName}.app`)
    const expect = { bundleId: this.host.bundleId, version: found.version, requirement }
    // 上次下载好的还能用（同一份发布包、校验仍通过）就不再下载
    if (existsSync(marker) && readFileSync(marker, 'utf8') === zip.sha512) {
      const good = await verifyBundle(newApp, expect).then(
        () => true,
        () => false
      )
      if (good) {
        this.ready = { app: newApp, requirement }
        return
      }
    }
    rmSync(dir, { recursive: true, force: true })
    mkdirSync(dir, { recursive: true })
    const zipPath = join(dir, basename(zip.url))
    const progress = this.tracker(found.version)
    try {
      await download(this.host, found.zipUrl, `${zipPath}.part`, signal, (b, total) => progress(b, total || zip.size))
      renameSync(`${zipPath}.part`, zipPath)
      if ((await sha512File(zipPath)) !== zip.sha512) {
        throw new UpdateError('verify', () => t('校验失败：下载的文件与发布的不一致，已删除，请重试'))
      }
      try {
        await unzip(zipPath, unpacked)
      } catch {
        throw new UpdateError('verify', () => t('校验失败：更新包无法解压'))
      }
      await verifyBundle(newApp, expect)
      signal.throwIfAborted()
    } catch (e) {
      rmSync(dir, { recursive: true, force: true })
      throw e
    }
    rmSync(zipPath, { force: true })
    writeFileSync(marker, zip.sha512)
    this.ready = { app: newApp, requirement }
  }

  private async downloadWin(found: Found): Promise<void> {
    if (!this.host.win) throw new UpdateError('other', () => t('更新程序未就绪'))
    try {
      await this.host.win.download(this.tracker(found.version))
    } catch (e) {
      if (isAbort(e)) throw e
      const message = e instanceof Error ? e.message : String(e)
      const kind = classifyWinError(message)
      if (kind === 'location') throw this.adminError()
      if (kind === 'verify') throw new UpdateError('verify', () => t('校验失败：下载的文件与发布的不一致，请重试'))
      if (kind === 'network') throw new UpdateError('network', () => t('无法连接下载服务器，请检查网络'))
      throw new UpdateError('other', () => message)
    }
  }

  // ---- 安装 ----

  /** 「重启更新」：录制 / 导出中拒绝；否则请求退出，真正退出时才开始替换。 */
  install(): UpdateInstallResult {
    if (this.state.kind !== 'ready') return { ok: false, message: t('没有已下载的更新') }
    const busy = this.host.busy()
    if (busy) {
      return {
        ok: false,
        busy: true,
        message: busy === 'recording' ? t('正在录制，停止后再重启更新') : t('正在导出，完成后再重启更新')
      }
    }
    if (this.installStarted) return { ok: true }
    const blocked = this.macInstallBlocked()
    if (blocked) return { ok: false, message: blocked }
    this.installRequested = true
    this.host.quit()
    return { ok: true }
  }

  /** 用户在未保存询问里选择留下：放弃这次安装，之后普通退出不能重启。 */
  cancelInstall(): void {
    this.installRequested = false
  }

  /** will-quit 时调用。返回开始安装的函数，在结束录制子进程之后调用。 */
  willQuit(): () => void {
    this.stop()
    const how = installAtQuit({
      requested: this.installRequested,
      started: this.installStarted,
      ready: this.state.kind === 'ready',
      onQuit: this.prefs.installOnQuit,
      busy: this.host.busy() !== null
    })
    return () => {
      if (!how) return
      try {
        if (this.mac) this.spawnMacInstall(how === 'relaunch')
        else if (this.host.win) {
          this.installStarted = true
          this.host.win.install(how === 'relaunch')
        }
      } catch (e) {
        // i18n-ignore: 日志
        this.host.warn(`update: 启动安装失败：${String(e)}`)
      }
    }
  }

  private macInstallBlocked(): string | null {
    if (!this.mac) return null
    if (!this.ready || !existsSync(this.ready.app)) return t('更新包已不在，请重新下载')
    return this.locationError()?.say() ?? null
  }

  private spawnMacInstall(relaunch: boolean): void {
    const blocked = this.macInstallBlocked()
    if (blocked || !this.ready) {
      // i18n-ignore: 日志
      this.host.warn(`update: 不能安装：${blocked ?? ''}`)
      return
    }
    const { app: newApp, requirement } = this.ready
    const dir = dirname(dirname(newApp))
    const script = join(dir, 'install.sh')
    writeFileSync(
      script,
      buildInstallScript({
        pid: this.host.pid,
        oldApp: this.host.bundlePath as string,
        newApp,
        trashApp: join(this.host.trashDir, trashName(this.host.appName, this.host.version)),
        relaunch,
        openArgs: this.host.relaunchArgs,
        logFile: join(dir, 'install.log'),
        requirement
      })
    )
    chmodSync(script, 0o700)
    const child = spawn('/bin/sh', [script], { detached: true, stdio: 'ignore' })
    // i18n-ignore: 日志
    child.on('error', (e) => this.host.warn(`update: 启动安装脚本失败：${String(e)}`))
    child.unref()
    this.installStarted = true
  }

  // ---- 其他 ----

  skip(version: string): void {
    this.setPrefs({ skippedVersion: version })
    if (this.found?.version !== version) return
    this.pendingAnnounce = null
    if (this.state.kind === 'downloading') this.cancel()
    else if (this.state.kind === 'available' || this.state.kind === 'ready') {
      this.ready = null
      this.set({ kind: 'up-to-date', checkedAt: Date.now() })
    }
  }

  openRelease(): void {
    this.host.openExternal(this.found?.htmlUrl ?? RELEASES_PAGE)
  }

  /** 临时目录里不比当前版本新的下载没有用了。 */
  private cleanOldDownloads(): void {
    try {
      for (const name of readdirSync(this.host.downloadDir)) {
        if (!isNewer(name, this.host.version)) rmSync(join(this.host.downloadDir, name), { recursive: true, force: true })
      }
    } catch {
      // 还没有下载过
    }
  }
}

/** 测试更新源的地址：目录路径或 file / http 地址，统一成以 / 结尾的 URL。 */
export function feedUrl(raw: string | undefined): string | null {
  const s = raw?.trim()
  if (!s) return null
  const url = /^(https?|file):/i.test(s) ? s : pathToFileURL(s).href
  return url.endsWith('/') ? url : `${url}/`
}
