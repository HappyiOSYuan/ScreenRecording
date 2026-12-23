// 录制服务：管理 sck-recorder 子进程（协议见 native/recorder/PROTOCOL.md）。
// 不依赖 electron，只用 Node 的 child_process / events / readline / path，便于单测。
import { spawn, type ChildProcess, type SpawnOptions } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import type {
  BeginOptions,
  PermissionKind,
  DisplayInfo,
  PermissionStatus,
  RecorderEvent,
  RecorderStateInfo,
  RecorderStateName,
  SourceList
} from '@shared/ipc'
import { createSessionDir } from '../paths'

/**
 * 启动录制程序。Windows 不能直接执行带 shebang 的脚本：开发/测试用的 fake-recorder（.mjs）改由 node 运行
 *（在 Electron 里用 ELECTRON_RUN_AS_NODE）。其他情况、其他平台一律直接执行。
 */
function spawnRecorder(binaryPath: string, args: string[], options: SpawnOptions & { env: NodeJS.ProcessEnv }): ChildProcess {
  if (process.platform === 'win32' && /\.(mjs|cjs|js)$/i.test(binaryPath)) {
    return spawn(process.execPath, [binaryPath, ...args], {
      ...options,
      env: { ...options.env, ELECTRON_RUN_AS_NODE: '1' }
    })
  }
  return spawn(binaryPath, args, options)
}

/** list 超时后，SIGTERM 到 SIGKILL 之间给的宽限 */
const LIST_KILL_GRACE_MS = 1000

/** 先 SIGTERM，graceMs 后还没退出就 SIGKILL；子进程退出后 resolve。 */
function terminateChild(child: ChildProcess, graceMs: number): Promise<void> {
  return new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve()
    const killTimer = setTimeout(() => {
      child.kill('SIGKILL')
    }, graceMs)
    child.once('close', () => {
      clearTimeout(killTimer)
      resolve()
    })
    child.kill('SIGTERM')
  })
}

export interface RecorderLogger {
  info(message: string): void
  warn(message: string): void
  error(message: string): void
}

export interface RecorderServiceOptions {
  binaryPath: string
  recordingsRoot: string
  /** 自己的进程号：录显示器时用 --exclude-pid 排除自己的窗口（HUD、倒计时） */
  ownPid: number
  log?: RecorderLogger
  /** 传给子进程的环境变量，默认继承当前进程 */
  env?: NodeJS.ProcessEnv
  /** 启动后等 started 的时限（毫秒），默认 10000 */
  startTimeoutMs?: number
  /** 发出 stop 后等 stopped 的时限，超时 SIGTERM，默认 15000 */
  stopTimeoutMs?: number
  /** SIGTERM 之后再等多久 SIGKILL，默认 5000 */
  killTimeoutMs?: number
  /** list 命令的时限（毫秒），超时 kill 并重试一次，默认 5000 */
  listTimeoutMs?: number
  /** 两次 list 都失败时用来构造降级显示器列表（由主进程用 Electron screen 提供） */
  fallbackDisplays?: () => DisplayInfo[]
}

export interface SessionFiles {
  screen: string
  cursor: string
  meta: string
}

export interface SessionResult {
  sessionDir: string
  files: SessionFiles
  reason: string
}

/** 出错时录到的时长不足这个数就不保留（删除会话目录） */
const MIN_SAVED_SECONDS = 1

const noopLog: RecorderLogger = { info: () => undefined, warn: () => undefined, error: () => undefined }

interface Deferred<T> {
  promise: Promise<T>
  resolve(v: T): void
  reject(e: Error): void
}

function deferred<T>(): Deferred<T> {
  let resolve!: (v: T) => void
  let reject!: (e: Error) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  // 没人等待时不要变成未处理的 rejection
  promise.catch(() => undefined)
  return { promise, resolve, reject }
}

interface Session {
  child: ChildProcess
  dir: string
  stoppedEvent: RecorderEvent | null
  lastError: string | null
  startTimer: NodeJS.Timeout | null
  stopTimer: NodeJS.Timeout | null
  killTimer: NodeJS.Timeout | null
  started: Deferred<void>
  stopped: Deferred<SessionResult> | null
  closed: boolean
  /** 收到 started 的时刻（毫秒），没开始则为 null */
  startedAtMs: number | null
}

/**
 * 事件：
 *  - 'state'    (info: RecorderStateInfo)  状态变化（含开始时刻）
 *  - 'event'    (ev: RecorderEvent)        录制程序的原始事件（started / warning / level / error / stopped）
 *  - 'finished' (result: SessionResult)    一次录制正常结束（手动停止或自行结束，如窗口被关闭）
 *  - 'interrupted' (saved: boolean)        已经开始的录制意外中断（应用退出导致的不算）；saved=已录内容是否保留
 */
export class RecorderService extends EventEmitter {
  private readonly opts: Required<Omit<RecorderServiceOptions, 'log' | 'env' | 'fallbackDisplays'>> & {
    fallbackDisplays: (() => DisplayInfo[]) | undefined
    log: RecorderLogger
    env: NodeJS.ProcessEnv | undefined
  }
  private info: RecorderStateInfo = { state: 'idle', sessionDir: null, startedAt: null, error: null }
  private session: Session | null = null
  /** 上一次成功的列表；录制期间（不能再跑 list）时返回它 */
  private lastSources: SourceList | null = null
  /** 正在运行的 list 子进程（list 与 record 永不并发） */
  private listChild: ChildProcess | null = null
  /** shutdown() 之后不再启动任何一次性命令（否则 list 被结束后会重试，又留下新进程） */
  private closing = false
  private listClosed: Promise<void> | null = null
  /** 进行中的读列表（含超时重试），期间的调用共用它 */
  private listing: Promise<SourceList> | null = null
  /** 倒计时等「马上要录」的阶段：状态仍是 idle，但也不允许跑 list */
  private listLocks = 0

  constructor(options: RecorderServiceOptions) {
    super()
    this.opts = {
      binaryPath: options.binaryPath,
      recordingsRoot: options.recordingsRoot,
      ownPid: options.ownPid,
      log: options.log ?? noopLog,
      env: options.env,
      startTimeoutMs: options.startTimeoutMs ?? 10000,
      stopTimeoutMs: options.stopTimeoutMs ?? 15000,
      killTimeoutMs: options.killTimeoutMs ?? 5000,
      listTimeoutMs: options.listTimeoutMs ?? 5000,
      fallbackDisplays: options.fallbackDisplays
    }
  }

  get state(): RecorderStateName {
    return this.info.state
  }

  getInfo(): RecorderStateInfo {
    return { ...this.info }
  }

  // ---- 一次性命令 ----

  /** 运行录制程序的一次性命令，返回 stdout 里最后一行 JSON。 */
  private runOnce(args: string[], timeoutMs?: number): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
      if (this.closing) return reject(new Error('录制服务正在退出'))
      const child = spawnRecorder(this.opts.binaryPath, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: this.opts.env ?? process.env
      })
      if (args[0] === 'list') {
        this.listChild = child
        this.listClosed = new Promise<void>((res) =>
          child.on('close', () => {
            if (this.listChild === child) {
              this.listChild = null
              this.listClosed = null
            }
            res()
          })
        )
      }
      let out = ''
      let err = ''
      child.stdout?.setEncoding('utf8')
      child.stderr?.setEncoding('utf8')
      child.stdout?.on('data', (d: string) => (out += d))
      child.stderr?.on('data', (d: string) => (err += d))
      let timer: NodeJS.Timeout | undefined
      let timedOut = false
      if (timeoutMs !== undefined) {
        timer = setTimeout(() => {
          timedOut = true
          // 超时必须结束子进程，否则它会一直占着系统的屏幕捕获：先 SIGTERM，1 秒后还没退出再 SIGKILL（Windows 上 kill 即终止）
          void terminateChild(child, LIST_KILL_GRACE_MS)
        }, timeoutMs)
      }
      child.on('error', (e) => {
        if (timer) clearTimeout(timer)
        reject(e)
      })
      child.on('close', (code) => {
        if (timer) clearTimeout(timer)
        // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
        if (timedOut) return reject(new Error(`录制程序 ${args[0]} 超过 ${String(timeoutMs)} 毫秒没有返回`))
        const lines = out.split('\n').filter((l) => l.trim() !== '')
        const last = lines[lines.length - 1]
        if (err.trim()) this.opts.log.warn(`recorder ${args[0]}: ${err.trim()}`)
        // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
        if (!last) return reject(new Error(`录制程序 ${args[0]} 没有输出（退出码 ${String(code)}）`))
        try {
          const parsed = JSON.parse(last) as Record<string, unknown>
          // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
          if (parsed['event'] === 'error') return reject(new Error(String(parsed['message'] ?? '未知错误')))
          resolve(parsed)
        } catch {
          // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
          reject(new Error(`录制程序 ${args[0]} 输出无法解析`))
        }
      })
    })
  }

  /** 进行中再调用不另起子进程，拿到同一份结果（listChild 只能管住一个子进程）。 */
  async listSources(thumbDir?: string): Promise<SourceList> {
    if (!this.canList()) return this.cachedOrDegraded()
    this.listing ??= this.readSources(thumbDir).finally(() => {
      this.listing = null
    })
    return this.listing
  }

  private async readSources(thumbDir?: string): Promise<SourceList> {
    const parse = (r: Record<string, unknown>): SourceList => ({
      displays: (r['displays'] ?? []) as SourceList['displays'],
      windows: (r['windows'] ?? []) as SourceList['windows']
    })
    const t = this.opts.listTimeoutMs
    try {
      const r = parse(await this.runOnce(thumbDir ? ['list', '--thumbnails', thumbDir] : ['list'], t))
      this.lastSources = r
      return r
    } catch (err) {
      this.opts.log.warn(`读取屏幕列表失败，重试一次（不带缩略图）：${String(err)}`)
    }
    if (!this.canList()) return this.cachedOrDegraded()
    try {
      const r = parse(await this.runOnce(['list'], t))
      this.lastSources = r
      return r
    } catch (err) {
      this.opts.log.warn(`读取屏幕列表再次失败，使用降级列表：${String(err)}`)
    }
    return this.cachedOrDegraded()
  }

  private canList(): boolean {
    return (this.info.state === 'idle' || this.info.state === 'error') && this.listLocks === 0
  }

  private cachedOrDegraded(): SourceList {
    if (this.lastSources) return this.lastSources
    return { displays: this.opts.fallbackDisplays?.() ?? [], windows: [], degraded: true }
  }

  /** 倒计时等阶段调用：期间 listSources 不启动子进程，并先结束正在跑的 list。返回解锁函数。 */
  async lockListing(): Promise<() => void> {
    this.listLocks++
    let released = false
    await this.endList()
    return () => {
      if (released) return
      released = true
      this.listLocks--
    }
  }

  /** 结束正在跑的 list 子进程，最多等 1 秒。 */
  private async endList(): Promise<void> {
    const child = this.listChild
    const closed = this.listClosed
    if (!child || !closed) return
    child.kill('SIGKILL')
    await Promise.race([closed, new Promise<void>((r) => setTimeout(r, 1000))])
  }

  async permissions(): Promise<PermissionStatus> {
    const r = await this.runOnce(['permissions'])
    return r as unknown as PermissionStatus
  }

  async requestPermission(kind: PermissionKind): Promise<PermissionStatus> {
    const r = await this.runOnce(['permissions', '--request', kind])
    return r as unknown as PermissionStatus
  }

  // ---- 状态 ----

  private setState(state: RecorderStateName, patch: Partial<RecorderStateInfo> = {}): void {
    this.info = { ...this.info, ...patch, state }
    this.emit('state', this.getInfo())
  }

  /** 从 error 回到 idle（HUD 关掉错误提示时调用）。 */
  reset(): void {
    // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
    if (this.info.state !== 'error') throw new Error(`状态 ${this.info.state} 不能 reset`)
    this.setState('idle', { sessionDir: null, startedAt: null, error: null })
  }

  // ---- 开始 ----

  /** 开始录制；收到 started 后 resolve。只能在 idle 状态调用。 */
  async start(options: BeginOptions): Promise<void> {
    // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
    if (this.info.state !== 'idle') throw new Error(`当前状态 ${this.info.state}，不能开始录制`)
    const { target, mic, systemAudio } = options
    const hasDisplay = typeof target.display === 'number'
    const hasWindow = typeof target.window === 'number'
    // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
    if (hasDisplay === hasWindow) throw new Error('录制对象必须二选一：显示器或窗口')

    this.setState('starting', { sessionDir: null, startedAt: null, error: null })
    await this.endList()
    let dir: string
    try {
      dir = await createSessionDir(this.opts.recordingsRoot)
    } catch (err) {
      // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
      this.setState('error', { error: `无法创建录制目录：${String(err)}` })
      throw err
    }
    this.info = { ...this.info, sessionDir: dir }

    const args = ['record', '--out', dir]
    if (hasDisplay) args.push('--display', String(target.display), '--exclude-pid', String(this.opts.ownPid))
    else args.push('--window', String(target.window))
    if (systemAudio) args.push('--system-audio')
    if (mic) args.push('--mic')

    const child = spawnRecorder(this.opts.binaryPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'], // stdin 必须保持为管道：录制程序读到 EOF 就会停
      env: this.opts.env ?? process.env
    })
    const session: Session = {
      child,
      dir,
      stoppedEvent: null,
      lastError: null,
      startTimer: null,
      stopTimer: null,
      killTimer: null,
      started: deferred<void>(),
      stopped: null,
      closed: false,
      startedAtMs: null
    }
    this.session = session
    this.opts.log.info(`recorder start: ${args.join(' ')}`)

    child.stdin?.on('error', () => undefined) // 子进程已退出时写入会 EPIPE
    child.stderr?.setEncoding('utf8')
    child.stderr?.on('data', (d: string) => {
      for (const line of d.split('\n')) if (line.trim()) this.opts.log.info(`recorder stderr: ${line}`)
    })
    if (child.stdout) {
      createInterface({ input: child.stdout }).on('line', (line) => this.onLine(session, line))
    }
    child.on('error', (err) => this.onClose(session, null, null, err))
    child.on('close', (code, signal) => this.onClose(session, code, signal, null))

    session.startTimer = setTimeout(() => {
      session.startTimer = null
      if (this.info.state !== 'starting') return
      this.opts.log.error('recorder: 启动超时')
      // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
      session.lastError = `录制程序 ${this.opts.startTimeoutMs / 1000} 秒内没有开始录制`
      child.kill('SIGKILL')
    }, this.opts.startTimeoutMs)

    await session.started.promise
  }

  private onLine(session: Session, line: string): void {
    if (session !== this.session || !line.trim()) return
    let ev: RecorderEvent
    try {
      ev = JSON.parse(line) as RecorderEvent
    } catch {
      this.opts.log.warn(`recorder: 无法解析的输出行 ${line}`)
      return
    }
    if (typeof ev.event !== 'string') return
    switch (ev.event) {
      case 'started':
        if (this.info.state === 'starting') {
          if (session.startTimer) clearTimeout(session.startTimer)
          session.startTimer = null
          session.startedAtMs = Date.now()
          this.setState('recording', { startedAt: session.startedAtMs })
          session.started.resolve()
        }
        break
      case 'error':
        // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
        session.lastError = String(ev.message ?? '未知错误')
        this.opts.log.error(`recorder error: ${session.lastError}`)
        break
      case 'warning':
        this.opts.log.warn(`recorder warning: ${String(ev.message ?? '')}`)
        break
      case 'stopped':
        session.stoppedEvent = ev
        // 自行结束（窗口被关闭、--duration 等）：不是我们要求的，也进入 stopping
        if (this.info.state === 'recording') this.setState('stopping')
        break
    }
    this.emit('event', ev)
  }

  // ---- 退出清理 ----

  /**
   * App 退出时同步调用（退出流程里等不了异步）：list 直接 SIGKILL；record 关 stdin 再 SIGTERM
   *（协议里都等同 stop，录制程序会自己写完文件后退出）。
   */
  killNow(): void {
    this.closing = true
    this.listChild?.kill('SIGKILL')
    const session = this.session
    if (session && !session.closed) {
      session.child.stdin?.end()
      session.child.kill('SIGTERM')
    }
  }

  /**
   * App 退出前调用：结束所有还在运行的 list 和 record 子进程，不留孤儿。
   * record 先关 stdin 再 SIGTERM（协议里都等同 stop，会正常写完文件）；宽限 graceMs 后仍在的 SIGKILL。
   */
  async shutdown(graceMs = 1500): Promise<void> {
    this.closing = true
    const pending: Promise<void>[] = []
    if (this.listChild) pending.push(terminateChild(this.listChild, graceMs))
    const session = this.session
    if (session && !session.closed) {
      session.child.stdin?.end()
      pending.push(terminateChild(session.child, graceMs))
    }
    await Promise.all(pending)
  }

  // ---- 停止 ----

  /** 停止录制：发 stop，等 stopped；超时 SIGTERM，再超时 SIGKILL。 */
  stop(): Promise<SessionResult> {
    const session = this.session
    if (this.info.state === 'stopping' && session?.stopped) return session.stopped.promise
    if (this.info.state !== 'recording' || !session) {
      // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
      return Promise.reject(new Error(`当前状态 ${this.info.state}，不能停止录制`))
    }
    session.stopped = deferred<SessionResult>()
    this.setState('stopping')
    session.child.stdin?.write('stop\n')
    session.child.stdin?.end()
    this.armKillTimers(session)
    return session.stopped.promise
  }

  private armKillTimers(session: Session): void {
    session.stopTimer = setTimeout(() => {
      session.stopTimer = null
      if (session.closed) return
      this.opts.log.warn('recorder: 停止超时，发送 SIGTERM')
      // i18n-ignore: 内部错误，界面上由 HudView 按种类显示，原文只进日志
      session.lastError ??= '录制程序没有按时收尾'
      session.child.kill('SIGTERM')
      session.killTimer = setTimeout(() => {
        session.killTimer = null
        if (session.closed) return
        this.opts.log.error('recorder: SIGTERM 无效，发送 SIGKILL')
        session.child.kill('SIGKILL')
      }, this.opts.killTimeoutMs)
    }, this.opts.stopTimeoutMs)
  }

  private clearTimers(session: Session): void {
    for (const k of ['startTimer', 'stopTimer', 'killTimer'] as const) {
      const t = session[k]
      if (t) clearTimeout(t)
      session[k] = null
    }
  }

  // ---- 进程结束 ----

  private onClose(session: Session, code: number | null, signal: NodeJS.Signals | null, spawnErr: Error | null): void {
    if (session.closed) return
    session.closed = true
    this.clearTimers(session)
    if (session !== this.session) return
    this.session = null

    // 录制程序自己报告出错收尾（reason 以 error 开头，如 ScreenCaptureKit -3805）：按出错处理，不当作正常结束
    const stoppedReason = session.stoppedEvent ? String(session.stoppedEvent.reason ?? 'unknown') : null
    const stoppedWithError = stoppedReason !== null && stoppedReason.startsWith('error')

    if (!spawnErr && session.stoppedEvent && !stoppedWithError) {
      const reason = stoppedReason ?? 'unknown'
      const result: SessionResult = {
        sessionDir: session.dir,
        files: {
          screen: join(session.dir, 'screen.mp4'),
          cursor: join(session.dir, 'cursor.jsonl'),
          meta: join(session.dir, 'meta.json')
        },
        reason
      }
      this.setState('idle', { startedAt: null, error: null })
      session.started.resolve() // 理论上 started 一定先到；兜底
      session.stopped?.resolve(result)
      this.emit('finished', result)
      return
    }

    // 异常结束：录到不足 1 秒的会话目录删掉；否则保留已写出的文件，状态里带会话目录
    const stoppedDetail = stoppedReason?.replace(/^error:?\s*/, '').trim()
    // i18n-ignore-start: 只进日志和状态，界面上由 HudView 按种类显示
    const detail = spawnErr
      ? `无法启动录制程序：${spawnErr.message}`
      : (session.lastError ??
        (stoppedDetail || null) ??
        `录制程序意外退出（退出码 ${String(code)}${signal ? `，信号 ${signal}` : ''}）`)
    // i18n-ignore-end
    const savedSec = session.startedAtMs === null ? 0 : (Date.now() - session.startedAtMs) / 1000
    this.opts.log.error(`recorder: ${detail}（会话目录 ${session.dir}，已录 ${savedSec.toFixed(1)} 秒）`)
    let sessionDir: string | null = session.dir
    if (savedSec < MIN_SAVED_SECONDS) {
      try {
        rmSync(session.dir, { recursive: true, force: true })
      } catch (err) {
        this.opts.log.warn(`recorder: 删除会话目录失败：${String(err)}`)
      }
      sessionDir = null
    }
    const err = new Error(detail)
    this.setState('error', { startedAt: null, error: detail, sessionDir })
    // 没开始就失败的不算「中断」；应用退出时结束子进程也不算
    if (session.startedAtMs !== null && !this.closing) this.emit('interrupted', sessionDir !== null)
    session.started.reject(err)
    session.stopped?.reject(err)
  }
}
