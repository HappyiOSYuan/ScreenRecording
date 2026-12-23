import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { RecorderEvent, RecorderStateName } from '@shared/ipc'
import { RecorderService, type RecorderServiceOptions } from './RecorderService'

const FAKE = fileURLToPath(new URL('../../../tests/fixtures/fake-recorder.mjs', import.meta.url))

let root: string
const services: RecorderService[] = []

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'sr-svc-'))
})

afterEach(async () => {
  for (const s of services.splice(0)) {
    if (s.state === 'recording') await s.stop().catch(() => undefined)
  }
  rmSync(root, { recursive: true, force: true })
})

function make(mode: string, extra: Partial<RecorderServiceOptions> = {}): RecorderService {
  const s = new RecorderService({
    binaryPath: FAKE,
    recordingsRoot: root,
    ownPid: 4321,
    env: { ...process.env, FAKE_RECORDER_MODE: mode },
    startTimeoutMs: 400,
    stopTimeoutMs: 400,
    killTimeoutMs: 300,
    ...extra
  })
  services.push(s)
  return s
}

function trackStates(s: RecorderService): RecorderStateName[] {
  const states: RecorderStateName[] = []
  s.on('state', (i: { state: RecorderStateName }) => states.push(i.state))
  return states
}

const display = { target: { display: 1 }, mic: false, systemAudio: true }

describe('list 与 record 不并发', () => {
  const callsOf = (file: string): string[][] =>
    readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])

  it('录制中调用 listSources 不 spawn，返回上次缓存', async () => {
    const calls = join(root, 'calls')
    const svc = make('normal', { env: { ...process.env, FAKE_RECORDER_MODE: 'normal', FAKE_RECORDER_CALLS_FILE: calls } })
    const first = await svc.listSources(join(root, 'thumbs'))
    await svc.start(display)
    const during = await svc.listSources(join(root, 'thumbs'))
    expect(during).toEqual(first)
    expect(callsOf(calls).map((c) => c[0])).toEqual(['list', 'record'])
    await svc.stop()
  })

  it('无缓存时录制中返回降级列表', async () => {
    const calls = join(root, 'calls')
    const svc = make('normal', { env: { ...process.env, FAKE_RECORDER_MODE: 'normal', FAKE_RECORDER_CALLS_FILE: calls } })
    await svc.start(display)
    const r = await svc.listSources()
    expect(r.degraded).toBe(true)
    expect(callsOf(calls).map((c) => c[0])).toEqual(['record'])
    await svc.stop()
  })

  it('list 进行中开始录制：先结束 list 再 spawn record', async () => {
    const calls = join(root, 'calls')
    const svc = make('list-hang', {
      listTimeoutMs: 20000,
      env: { ...process.env, FAKE_RECORDER_MODE: 'list-hang', FAKE_RECORDER_LIST_HANG: 'always', FAKE_RECORDER_CALLS_FILE: calls }
    })
    const pending = svc.listSources()
    await new Promise((r) => setTimeout(r, 300))
    await svc.start(display)
    const r = await pending
    expect(r.degraded).toBe(true)
    expect(callsOf(calls).map((c) => c[0])).toEqual(['list', 'record'])
    await svc.stop()
  })
})

describe('一次性命令', () => {
  it('listSources 返回显示器和窗口', async () => {
    const r = await make('normal').listSources(join(root, 'thumbs'))
    expect(r.displays[0]).toMatchObject({ id: 1, main: true, scale: 2 })
    expect(r.windows[0]).toMatchObject({ id: 42, appName: 'Fake App' })
  })

  describe('listSources 超时', () => {
    const callsOf = (file: string): string[][] =>
      readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string[])

    it('带缩略图超时 → 不带缩略图重试成功', async () => {
      const calls = join(root, 'calls')
      const svc = make('list-hang', { listTimeoutMs: 300, env: { ...process.env, FAKE_RECORDER_MODE: 'list-hang', FAKE_RECORDER_CALLS_FILE: calls } })
      const r = await svc.listSources(join(root, 'thumbs'))
      expect(r.degraded).toBeUndefined()
      expect(r.windows[0]).toMatchObject({ id: 42 })
      const c = callsOf(calls)
      expect(c).toHaveLength(2)
      expect(c[0]).toContain('--thumbnails')
      expect(c[1]).not.toContain('--thumbnails')
    })

    const isAlive = (pid: number): boolean => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    }
    const pidsOf = (file: string): number[] =>
      readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map(Number)

    it('list 超时后子进程必须被结束（fake 忽略 SIGTERM，要靠 SIGKILL 兜底），不留孤儿', async () => {
      const pids = join(root, 'pids')
      const svc = make('list-hang', {
        listTimeoutMs: 300,
        fallbackDisplays: () => [],
        env: { ...process.env, FAKE_RECORDER_MODE: 'list-hang', FAKE_RECORDER_LIST_HANG: 'always', FAKE_RECORDER_PID_FILE: pids }
      })
      const t0 = Date.now()
      await svc.listSources(join(root, 'thumbs'))
      const list = pidsOf(pids)
      expect(list).toHaveLength(2) // 带缩略图一次 + 不带缩略图重试一次
      expect(list.some(isAlive)).toBe(false)
      // 每次超时：300ms + SIGTERM 无效后的 1s 宽限（Windows 上 SIGTERM 即强制结束，没有宽限期）
      if (process.platform !== 'win32') expect(Date.now() - t0).toBeGreaterThanOrEqual(2400)
    })

    it('shutdown() 结束正在运行的 list 子进程', async () => {
      const pids = join(root, 'pids')
      const svc = make('list-hang', {
        listTimeoutMs: 60000,
        env: { ...process.env, FAKE_RECORDER_MODE: 'list-hang', FAKE_RECORDER_LIST_HANG: 'always', FAKE_RECORDER_PID_FILE: pids }
      })
      const pending = svc.listSources(join(root, 'thumbs')).catch(() => undefined)
      await new Promise((res) => setTimeout(res, 500))
      const [pid] = pidsOf(pids)
      expect(isAlive(pid)).toBe(true)
      await svc.shutdown(300)
      expect(isAlive(pid)).toBe(false)
      await pending
    }, 15000)

    it('killNow() 同步结束正在运行的 list 子进程', async () => {
      const pids = join(root, 'pids')
      const svc = make('list-hang', {
        listTimeoutMs: 60000,
        env: { ...process.env, FAKE_RECORDER_MODE: 'list-hang', FAKE_RECORDER_LIST_HANG: 'always', FAKE_RECORDER_PID_FILE: pids }
      })
      const pending = svc.listSources(join(root, 'thumbs')).catch(() => undefined)
      await new Promise((res) => setTimeout(res, 500))
      const [pid] = pidsOf(pids)
      svc.killNow()
      await pending
      expect(isAlive(pid)).toBe(false)
    }, 15000)

    it('shutdown() 结束正在录制的 record 子进程', async () => {
      const pids = join(root, 'pids')
      const svc = make('stop-deaf', { env: { ...process.env, FAKE_RECORDER_MODE: 'stop-deaf', FAKE_RECORDER_PID_FILE: pids } })
      await svc.start(display)
      const pid = pidsOf(pids).at(-1) as number
      expect(isAlive(pid)).toBe(true)
      await svc.shutdown(300)
      expect(isAlive(pid)).toBe(false)
    }, 15000)

    it('两次都超时 → 降级列表，子进程都被 kill', async () => {
      const calls = join(root, 'calls')
      const svc = make('list-hang', {
        listTimeoutMs: 300,
        fallbackDisplays: () => [{ id: 7, main: true, width: 1, height: 1, pixelWidth: 2, pixelHeight: 2, scale: 2 }],
        env: { ...process.env, FAKE_RECORDER_MODE: 'list-hang', FAKE_RECORDER_LIST_HANG: 'always', FAKE_RECORDER_CALLS_FILE: calls }
      })
      const r = await svc.listSources(join(root, 'thumbs'))
      expect(r).toMatchObject({ degraded: true, windows: [] })
      expect(r.displays[0]?.id).toBe(7)
      expect(callsOf(calls)).toHaveLength(2)
      // 无孤儿：没有以本次 fake 脚本 + list 参数运行的进程
      await new Promise((res) => setTimeout(res, 200))
      if (process.platform === 'win32') return // 没有 pgrep；Windows 上 kill 直接终止进程，这里不再核对孤儿进程
      let alive = ''
      try {
        alive = execFileSync('pgrep', ['-f', `${FAKE} list`], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
      } catch {
        // pgrep 没匹配到时退出码为 1
      }
      expect(alive).toBe('')
    })
  })

  it('permissions / requestPermission', async () => {
    expect((await make('normal').permissions()).screen).toBe(true)
    expect((await make('no-screen').requestPermission('screen')).screen).toBe(false)
  })

  it('二进制不存在时抛错', async () => {
    const s = make('normal', { binaryPath: join(root, 'nope') })
    await expect(s.permissions()).rejects.toThrow()
  })
})

describe('状态机', () => {
  it('idle → starting → recording → stopping → idle，并返回会话文件', async () => {
    const s = make('normal')
    const states = trackStates(s)
    const finished: string[] = []
    s.on('finished', (r: { sessionDir: string }) => finished.push(r.sessionDir))
    expect(s.state).toBe('idle')
    await s.start(display)
    expect(s.state).toBe('recording')
    expect(s.getInfo().startedAt).toBeTypeOf('number')
    const r = await s.stop()
    expect(states).toEqual(['starting', 'recording', 'stopping', 'idle'])
    expect(s.state).toBe('idle')
    expect(r.reason).toBe('stdin')
    expect(r.sessionDir.startsWith(root)).toBe(true)
    expect(existsSync(r.files.screen)).toBe(true)
    expect(existsSync(r.files.cursor)).toBe(true)
    expect(existsSync(r.files.meta)).toBe(true)
    expect(finished).toEqual([r.sessionDir])
  })

  it('显示器模式带 --exclude-pid，窗口模式不带；音频参数按选项', async () => {
    const argvFile = join(root, 'argv.json')
    const env = { ...process.env, FAKE_RECORDER_MODE: 'normal', FAKE_RECORDER_ARGV_FILE: argvFile }
    const s1 = make('normal', { env })
    await s1.start({ target: { display: 7 }, mic: true, systemAudio: true })
    await s1.stop()
    const a1 = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
    expect(a1.slice(0, 1)).toEqual(['record'])
    expect(a1).toEqual(expect.arrayContaining(['--display', '7', '--exclude-pid', '4321', '--system-audio', '--mic']))

    const s2 = make('normal', { env })
    await s2.start({ target: { window: 42 }, mic: false, systemAudio: false })
    await s2.stop()
    const a2 = JSON.parse(readFileSync(argvFile, 'utf8')) as string[]
    expect(a2).toEqual(expect.arrayContaining(['--window', '42']))
    expect(a2).not.toContain('--exclude-pid')
    expect(a2).not.toContain('--mic')
    expect(a2).not.toContain('--system-audio')
  })

  it('会话目录名重名时加 -2', async () => {
    const a = make('normal')
    await a.start(display)
    const ra = await a.stop()
    expect(ra.sessionDir).toMatch(/\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}(-\d+)?$/)
    const b = make('normal')
    await b.start(display)
    const rb = await b.stop()
    expect(rb.sessionDir).not.toBe(ra.sessionDir)
  })

  it('非法状态调用抛错', async () => {
    const s = make('normal')
    await expect(s.stop()).rejects.toThrow()
    expect(() => s.reset()).toThrow()
    await s.start(display)
    await expect(s.start(display)).rejects.toThrow()
    await s.stop()
    await expect(s.stop()).rejects.toThrow()
  })

  it('录制对象必须二选一', async () => {
    const s = make('normal')
    await expect(s.start({ target: {}, mic: false, systemAudio: false })).rejects.toThrow()
    await expect(s.start({ target: { display: 1, window: 2 }, mic: false, systemAudio: false })).rejects.toThrow()
    expect(s.state).toBe('idle')
  })

  it('stopping 期间再次 stop 返回同一个结果', async () => {
    const s = make('normal')
    await s.start(display)
    const [a, b] = await Promise.all([s.stop(), s.stop()])
    expect(a.sessionDir).toBe(b.sessionDir)
  })

  it('warning / level 事件原样转发', async () => {
    const s = make('warning')
    const events: RecorderEvent[] = []
    s.on('event', (e: RecorderEvent) => events.push(e))
    await s.start({ target: { display: 1 }, mic: true, systemAudio: false })
    await new Promise((r) => setTimeout(r, 150))
    await s.stop()
    expect(events.map((e) => e.event)).toEqual(expect.arrayContaining(['started', 'warning', 'level', 'stopped']))
    expect(events.find((e) => e.event === 'warning')?.message).toMatch(/accessibility/)
  })
})

async function startAndGetDir(s: RecorderService): Promise<string> {
  await s.start(display)
  return s.getInfo().sessionDir as string
}

describe('异常', () => {
  it('启动超时：kill 并进 error，之后可 reset 回 idle 再录', async () => {
    const s = make('start-timeout')
    const states = trackStates(s)
    await expect(s.start(display)).rejects.toThrow(/没有开始录制/)
    expect(s.state).toBe('error')
    expect(s.getInfo().error).toMatch(/没有开始录制/)
    expect(states).toEqual(['starting', 'error'])
    s.reset()
    expect(s.state).toBe('idle')
    expect(s.getInfo().sessionDir).toBeNull()
  })

  it('启动失败（程序报错退出）进 error，错误文字来自 error 事件', async () => {
    const s = make('start-fail')
    await expect(s.start(display)).rejects.toThrow('fake start failure')
    expect(s.state).toBe('error')
  })

  it('二进制不存在：进 error', async () => {
    const s = make('normal', { binaryPath: join(root, 'nope') })
    await expect(s.start(display)).rejects.toThrow(/无法启动录制程序/)
    expect(s.state).toBe('error')
  })

  it('录制中崩溃（不足 1 秒）：进 error，会话目录被删除', async () => {
    const s = make('crash')
    const dir = await startAndGetDir(s)
    await new Promise<void>((resolve) => s.once('state', () => resolve()))
    expect(s.state).toBe('error')
    const info = s.getInfo()
    expect(info.sessionDir).toBeNull()
    expect(info.error).toMatch(/意外退出/)
    expect(existsSync(dir)).toBe(false)
  })

  it('录制中崩溃（超过 1 秒）：进 error，保留已写出的文件并带会话目录', async () => {
    const s = make('crash', { env: { ...process.env, FAKE_RECORDER_MODE: 'crash', FAKE_RECORDER_CRASH_AFTER_MS: '1300' } })
    await s.start(display)
    await new Promise<void>((resolve) => s.once('state', () => resolve()))
    expect(s.state).toBe('error')
    const info = s.getInfo()
    expect(info.sessionDir).not.toBeNull()
    expect(existsSync(join(info.sessionDir as string, 'screen.mp4'))).toBe(true)
    expect(existsSync(join(info.sessionDir as string, 'cursor.jsonl'))).toBe(true)
  })

  it('stopped 的 reason 以 error 开头（-3805）：按出错处理，不发 finished，不足 1 秒删目录', async () => {
    const s = make('error-stop')
    const finished: unknown[] = []
    s.on('finished', (r) => finished.push(r))
    const dir = await startAndGetDir(s)
    await new Promise<void>((resolve) => s.on('state', (i: { state: string }) => i.state === 'error' && resolve()))
    const info = s.getInfo()
    expect(info.error).toMatch(/-3805/)
    expect(info.sessionDir).toBeNull()
    expect(existsSync(dir)).toBe(false)
    expect(finished).toEqual([])
  })

  it('stopped 带 error 但已录超过 1 秒：保留会话目录', async () => {
    const s = make('error-stop', {
      env: { ...process.env, FAKE_RECORDER_MODE: 'error-stop', FAKE_RECORDER_ERROR_AFTER_MS: '1300' }
    })
    await s.start(display)
    await new Promise<void>((resolve) => s.on('state', (i: { state: string }) => i.state === 'error' && resolve()))
    const info = s.getInfo()
    expect(info.sessionDir).not.toBeNull()
    expect(existsSync(join(info.sessionDir as string, 'meta.json'))).toBe(true)
  })

  // Windows 的 kill('SIGTERM') 等同强制终止，「忽略 SIGTERM」无法模拟，下面两个用例只在 mac/Linux 上有意义
  it.skipIf(process.platform === 'win32')('stop 时程序不收尾：SIGTERM 后进 error，stop 的 Promise 被拒绝', async () => {
    const s = make('stop-hang')
    await s.start(display)
    await expect(s.stop()).rejects.toThrow(/没有按时收尾/)
    expect(s.state).toBe('error')
  })

  it.skipIf(process.platform === 'win32')('SIGTERM 也无效：再 SIGKILL', async () => {
    const s = make('stop-deaf')
    await s.start(display)
    const t0 = Date.now()
    await expect(s.stop()).rejects.toThrow()
    expect(Date.now() - t0).toBeGreaterThanOrEqual(600)
    expect(s.state).toBe('error')
  })

  it('录制程序自行结束（窗口被关闭）：走 stopping → idle，并发 finished', async () => {
    const s = make('auto-stop')
    const states = trackStates(s)
    const finished = new Promise<{ reason: string }>((resolve) => s.once('finished', resolve))
    await s.start({ target: { window: 42 }, mic: false, systemAudio: false })
    const r = await finished
    expect(r.reason).toBe('window-closed')
    expect(states).toEqual(['starting', 'recording', 'stopping', 'idle'])
  })
})

describe('interrupted 事件', () => {
  const watch = (s: RecorderService): boolean[] => {
    const seen: boolean[] = []
    s.on('interrupted', (saved: boolean) => seen.push(saved))
    return seen
  }
  const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 900))

  it('已开始的录制意外结束时发出', async () => {
    const svc = make('crash')
    const seen = watch(svc)
    await svc.start(display)
    await settle()
    expect(seen).toEqual([false])
  })

  it('正常停止、没能开始、应用退出时结束：不发', async () => {
    const normal = make('normal')
    const a = watch(normal)
    await normal.start(display)
    await normal.stop()

    const failing = make('start-fail')
    const b = watch(failing)
    await expect(failing.start(display)).rejects.toThrow()

    const quitting = make('stop-hang')
    const c = watch(quitting)
    await quitting.start(display)
    quitting.killNow()
    await settle()

    expect([a, b, c]).toEqual([[], [], []])
    expect(quitting.state).toBe('error')
  })
})
