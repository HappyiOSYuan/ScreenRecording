// 默认用现有 fake-recorder 起真实子进程；出错收尾那条用脚本化的假子进程（时长可控、不等待）。
import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { forAll, forAllAsync, type Rand } from '../../core/__fixtures__/random'
import { RecorderService } from './RecorderService'

const env = vi.hoisted(() => ({
  fake: null as null | (() => unknown),
  spawned: [] as Array<{ tag: string; cmd: string; child: unknown }>,
  overlaps: [] as string[]
}))

vi.mock('node:child_process', async (original) => {
  const real = await original<typeof import('node:child_process')>()
  const spawn = (bin: string, args: string[], options: { env: NodeJS.ProcessEnv }): unknown => {
    if (env.fake) return env.fake()
    const tag = options.env['RUN_TAG'] ?? ''
    // Windows 上脚本由 node 启动，第一个参数是脚本路径，命令在它后面
    const cmd = args[0] === FAKE ? args[1] : args[0]
    // list 既不能与 record 并存，也不能与另一个 list 并存
    const others = cmd === 'record' ? ['list'] : cmd === 'list' ? ['record', 'list'] : []
    for (const s of env.spawned) {
      const c = s.child as ChildProcess
      if (s.tag === tag && others.includes(s.cmd) && c.exitCode === null && c.signalCode === null) env.overlaps.push(`${tag}: ${cmd} 时 ${s.cmd} 还活着`)
    }
    const child = real.spawn(bin, args, options as never)
    env.spawned.push({ tag, cmd, child })
    return child
  }
  return { ...real, default: { ...real, spawn }, spawn }
})

const FAKE = fileURLToPath(new URL('../../../tests/fixtures/fake-recorder.mjs', import.meta.url))
let root: string
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'sr-prop-'))
})
/** 用例失败时也要先让服务进入退出状态，否则下面杀掉 list 后它会重试，留下孤儿进程 */
const services: RecorderService[] = []
afterAll(() => {
  for (const s of services) s.killNow()
  for (const s of env.spawned) (s.child as ChildProcess).kill('SIGKILL')
  rmSync(root, { recursive: true, force: true })
})

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
const alive = (tag: string): string[] =>
  env.spawned
    .filter((s) => s.tag === tag)
    .filter((s) => (s.child as ChildProcess).exitCode === null && (s.child as ChildProcess).signalCode === null)
    .map((s) => s.cmd)

type Plan = ReturnType<typeof randomPlan>

function randomPlan(r: Rand) {
  return {
    hang: r.bool(0.5),
    /** true：超时设得短，退出前等 list 自己超时返回；false：超时设得很长，带着在跑的 list 退出 */
    settle: r.bool(),
    quit: r.pick(['killNow', 'shutdown'] as const),
    ops: [
      // 一半的组以「列表还在读就开始录制」开头
      ...(r.bool() ? ([{ op: 'list', wait: 60 }, { op: 'start', wait: 0 }] as const) : []),
      ...Array.from({ length: r.int(2, 5) }, () => ({
        op: r.pick(['list', 'list', 'start', 'stop', 'lock'] as const),
        wait: r.pick([0, 20, 90])
      }))
    ]
  }
}

/** 前三组固定覆盖：列表挂住时超时返回、带着挂住的列表 killNow / shutdown（随机组合未必碰得上） */
const FIXED: Plan[] = [
  { hang: true, settle: true, quit: 'shutdown', ops: [] },
  { hang: true, settle: false, quit: 'killNow', ops: [] },
  { hang: true, settle: false, quit: 'shutdown', ops: [] }
]

async function run(tag: string, { hang, settle, quit, ops }: Plan): Promise<void> {
  const s = new RecorderService({
    binaryPath: FAKE,
    recordingsRoot: join(root, tag),
    ownPid: 1,
    env: {
      ...process.env,
      RUN_TAG: tag,
      FAKE_RECORDER_MODE: hang ? 'list-hang' : 'normal',
      FAKE_RECORDER_LIST_HANG: 'always'
    },
    listTimeoutMs: settle ? 120 : 30000,
    startTimeoutMs: 3000
  })
  services.push(s)
  const pending: Promise<unknown>[] = []
  let unlock: (() => void) | null = null
  const list = (): void => void pending.push(s.listSources())
  for (const { op, wait } of ops) {
    if (op === 'list') list()
    else if (op === 'start' && s.state === 'idle') pending.push(s.start({ target: { display: 1 }, mic: false, systemAudio: false }).catch(() => undefined))
    else if (op === 'stop' && s.state === 'recording') pending.push(s.stop().catch(() => undefined))
    else if (op === 'lock') {
      if (unlock) {
        unlock()
        unlock = null
      } else unlock = await s.lockListing()
    }
    await sleep(wait)
  }
  if (settle) {
    // 回到可以读列表的状态，再发一次；超时返回时子进程必须已经结束
    ;(unlock as (() => void) | null)?.()
    await Promise.resolve()
    if (s.state === 'starting') await sleep(500)
    if (s.state === 'recording') await s.stop()
    list()
    const timely = await Promise.race([Promise.all(pending).then(() => true), sleep(6000).then(() => false)])
    expect(timely, 'list 超时后没有返回').toBe(true)
    expect(alive(tag).filter((c) => c === 'list'), '超时后还活着的 list').toEqual([])
  } else {
    list()
    await sleep(60)
  }
  const quitAt = env.spawned.length
  if (quit === 'killNow') s.killNow()
  else await s.shutdown(200)
  for (let i = 0; i < 100 && alive(tag).length > 0; i++) await sleep(10)
  expect(alive(tag), '退出后还活着的子进程').toEqual([])
  expect(env.spawned.slice(quitAt).filter((x) => x.tag === tag).map((x) => x.cmd), '退出后又启动').toEqual([])
}

/** 并发读列表之后做什么；mode=retry 时第一次已超时，在重试阶段再插入几次调用 */
const CONCURRENT = (['start', 'killNow', 'shutdown'] as const).flatMap((then) =>
  (['normal', 'hang', 'retry'] as const).map((mode) => ({ then, mode }))
)

async function runConcurrent(tag: string, n: number, late: number, { then, mode }: (typeof CONCURRENT)[number]): Promise<void> {
  const s = new RecorderService({
    binaryPath: FAKE,
    recordingsRoot: join(root, tag),
    ownPid: 1,
    env: {
      ...process.env,
      RUN_TAG: tag,
      FAKE_RECORDER_MODE: mode === 'normal' ? 'normal' : 'list-hang',
      FAKE_RECORDER_LIST_HANG: 'always'
    },
    // hang：超时设得很长，只能靠 start / 退出结束 list
    listTimeoutMs: mode === 'retry' ? 400 : 30000,
    startTimeoutMs: 3000
  })
  services.push(s)
  try {
    const lists = (): number => env.spawned.filter((x) => x.tag === tag && x.cmd === 'list').length
    const calls = Array.from({ length: n }, () => s.listSources())
    expect(lists(), '并发调用起的 list 数').toBe(1)
    if (mode === 'retry') {
      await vi.waitFor(() => expect(lists()).toBe(2), { timeout: 4000, interval: 10 })
      calls.push(...Array.from({ length: late }, () => s.listSources()))
      expect(lists(), '重试阶段的调用又起了 list').toBe(2)
    }
    const results = Promise.all(calls)
    results.catch(() => undefined)
    if (then === 'start') await s.start({ target: { display: 1 }, mic: false, systemAudio: false })
    else if (then === 'killNow') s.killNow()
    else await s.shutdown(200)
    const got = await Promise.race([results, sleep(3000).then(() => null)])
    expect(got, '有 listSources 调用没有返回').not.toBeNull()
    for (const r of got!) {
      expect(r, '并发调用结果不一致').toEqual(got![0])
      expect(Array.isArray(r.displays)).toBe(true)
    }
    expect(alive(tag).filter((c) => c === 'list'), '还活着的 list').toEqual([])
    if (then === 'start') {
      await s.stop()
      await s.shutdown(200)
    }
    for (let i = 0; i < 100 && alive(tag).length > 0; i++) await sleep(10)
    expect(alive(tag), '退出后还活着的子进程').toEqual([])
  } finally {
    s.killNow() // 中途失败时停掉重试，免得串到后面的用例
  }
}

const overlapsOf = (prefix: string): string[] => env.overlaps.filter((o) => o.startsWith(prefix))

describe('属性：录制子进程', () => {
  it.concurrent('[并发读列表漏管 list：打断录制、留下孤儿进程] 2–4 次并发后开始或退出', async () => {
    env.fake = null
    const cases = CONCURRENT.map((c, i) => ({ ...c, n: 2 + (i % 3), late: 1 + (i % 2), tag: `con${i + 1}` }))
    const done = await Promise.allSettled(
      cases.map((c) =>
        runConcurrent(c.tag, c.n, c.late, c).catch((e: unknown) => Promise.reject(new Error(`输入=${JSON.stringify(c)}\n${String(e)}`)))
      )
    )
    expect(done.flatMap((x) => (x.status === 'rejected' ? [String(x.reason)] : []))).toEqual([])
    expect(overlapsOf('con')).toEqual([])
  }, 20000)

  it.concurrent('[录制中跑 list 打断录制；超时或退出后留下孤儿进程] 任意操作顺序', async () => {
    env.fake = null
    let n = 0
    const all: Promise<void>[] = []
    // 每组起真实子进程，组间并行以控制总时长
    await forAllAsync(10, randomPlan, async (random) => {
      const p = FIXED[n] ?? random
      const tag = `run${++n}`
      const done = run(tag, p)
      done.catch(() => undefined)
      all.push(done.catch((e: unknown) => Promise.reject(new Error(`seed=${tag.slice(3)} 输入=${JSON.stringify(p)}\n${String(e)}`))))
    })
    // 等所有组结束再报错，免得没跑完的组影响下一条测试
    const failed = (await Promise.allSettled(all)).find((x) => x.status === 'rejected')
    if (failed) throw failed.reason
    expect(overlapsOf('run')).toEqual([])
  }, 20000)

  it('[录制出错却当作正常结束、打开编辑器] 任意出错原因和时长：不发 finished，不足 1 秒删目录', async () => {
    let child: ReturnType<typeof fakeChild> | undefined
    function fakeChild() {
      return Object.assign(new EventEmitter(), {
        stdin: new PassThrough(),
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        exitCode: null,
        signalCode: null,
        kill: () => true
      })
    }
    env.fake = () => (child = fakeChild())
    let now = 1_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    const reasons = ['error', 'error:-3805', 'error: Code=-3815 stream stopped', 'error:disk full']
    const cases: Array<{ reason: string; ms: number; code: number }> = []
    forAll(
      40,
      (r) => ({ reason: r.pick(reasons), ms: r.pick([r.int(0, 999), r.int(1000, 100000)]), code: r.int(0, 2) }),
      (c) => void cases.push(c)
    )
    try {
      for (const { reason, ms, code } of cases) {
        const input = JSON.stringify({ reason, ms, code })
        const s = new RecorderService({ binaryPath: 'x', recordingsRoot: join(root, 'err'), ownPid: 1 })
        let finished = 0
        s.on('finished', () => finished++)
        child = undefined
        const started = s.start({ target: { display: 1 }, mic: false, systemAudio: false })
        await vi.waitFor(() => expect(child?.stdout.listenerCount('data')).toBeGreaterThan(0), { interval: 1 })
        child!.stdout.write('{"event":"started"}\n')
        await started
        const dir = s.getInfo().sessionDir as string
        now += ms
        child!.stdout.write(JSON.stringify({ event: 'stopped', reason }) + '\n')
        await vi.waitFor(() => expect(s.state).toBe('stopping'), { interval: 1 })
        child!.emit('close', code, null)
        expect(s.state, input).toBe('error')
        expect(finished, input).toBe(0)
        expect(existsSync(dir), input).toBe(ms >= 1000)
        expect(s.getInfo().sessionDir, input).toBe(ms >= 1000 ? dir : null)
      }
    } finally {
      clock.mockRestore()
      env.fake = null
    }
  })
})
