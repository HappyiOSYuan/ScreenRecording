#!/usr/bin/env node
// 模拟 sck-recorder（协议见 native/recorder/PROTOCOL.md），用于单测和 e2e。
// 行为由环境变量 FAKE_RECORDER_MODE 决定：
//   normal        正常录制；stdin 收到 stop 或 EOF 后收尾
//   no-screen     permissions 里 screen=false
//   start-timeout 不发 started，也不退出
//   start-fail    发 error 后以 2 退出
//   crash         started 后 FAKE_RECORDER_CRASH_AFTER_MS（默认 300）毫秒以 1 退出，不发 stopped
//   warning       started 后发一条 warning
//   mic           started 后每 50ms 发 level
//   auto-stop     started 后 400ms 自己发 error(window closed) + stopped 并退出
//   stop-hang     忽略 stop，收到 SIGTERM 才退出（无 stopped）
//   stop-deaf     忽略 stop 和 SIGTERM（要 SIGKILL）
//   list-hang     list 命令挂住不返回（带 --thumbnails 时挂；FAKE_RECORDER_LIST_HANG=always 则一直挂）
//   error-stop    started 后 FAKE_RECORDER_ERROR_AFTER_MS（默认 300）毫秒发 stopped(reason=error:…-3805…) 并退出
// 其余环境变量：FAKE_RECORDER_NO_MIC_FILE 该文件存在时 permissions 不给 micName（没有麦克风设备）
//   FAKE_RECORDER_ARGV_FILE 把收到的参数写到该文件（JSON）
//   FAKE_RECORDER_PID_FILE     每次启动追加一行自己的 pid（测试用来确认子进程已被结束）
//   FAKE_RECORDER_CALLS_FILE   每次调用追加一行 JSON（[cmd, ...args]），看调用顺序
//   FAKE_RECORDER_ACCESSIBILITY=denied  permissions 里 accessibility=false，record 时发没有点击监听的 warning
//   FAKE_RECORDER_MIC          麦克风权限初值：granted（默认）| notDetermined | denied；
//                              notDetermined 时 `permissions --request microphone` 之后变成
//                              FAKE_RECORDER_MIC_AFTER_REQUEST（granted 或 denied，默认 granted），靠 FAKE_RECORDER_STATE_FILE 记忆
import { appendFileSync, copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cursorJsonl } from './fakeCursor.mjs'

const mode = process.env.FAKE_RECORDER_MODE ?? 'normal'
if (process.env.FAKE_RECORDER_PID_FILE) appendFileSync(process.env.FAKE_RECORDER_PID_FILE, `${process.pid}\n`)
const [cmd, ...args] = process.argv.slice(2)
const here = dirname(fileURLToPath(import.meta.url))
const fixture = join(here, 'rec-synthetic')
const emit = (o) => process.stdout.write(JSON.stringify(o) + '\n')
const arg = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

if (process.env.FAKE_RECORDER_ARGV_FILE) {
  writeFileSync(process.env.FAKE_RECORDER_ARGV_FILE, JSON.stringify([cmd, ...args]))
}

if (process.env.FAKE_RECORDER_CALLS_FILE) {
  appendFileSync(process.env.FAKE_RECORDER_CALLS_FILE, JSON.stringify([cmd, ...args]) + '\n')
}

const accessibility = process.env.FAKE_RECORDER_ACCESSIBILITY !== 'denied'

const micState = () => {
  const initial = process.env.FAKE_RECORDER_MIC ?? 'granted'
  const file = process.env.FAKE_RECORDER_STATE_FILE
  if (initial === 'notDetermined' && file && existsSync(file)) return process.env.FAKE_RECORDER_MIC_AFTER_REQUEST ?? 'granted'
  return initial
}

if (cmd === 'list') {
  const thumbs = arg('--thumbnails')
  if (mode === 'list-hang' && (thumbs || process.env.FAKE_RECORDER_LIST_HANG === 'always')) {
    process.on('SIGTERM', () => undefined)
    setInterval(() => undefined, 1000)
    await new Promise(() => undefined)
  }
  if (thumbs) mkdirSync(thumbs, { recursive: true })
  emit({
    event: 'list',
    displays: [{ id: 1, main: true, width: 1440, height: 900, pixelWidth: 2880, pixelHeight: 1800, scale: 2 }],
    windows: [
      {
        id: 42,
        pid: 4242,
        bundleId: 'com.example.fake',
        appName: 'Fake App',
        title: 'Fake Window',
        frame: { x: 100, y: 100, w: 800, h: 600 },
        onScreen: true
      }
    ]
  })
} else if (cmd === 'permissions') {
  if (arg('--request') === 'microphone' && process.env.FAKE_RECORDER_STATE_FILE) {
    writeFileSync(process.env.FAKE_RECORDER_STATE_FILE, 'requested')
  }
  const noMic = process.env.FAKE_RECORDER_NO_MIC_FILE
  const micName = noMic && existsSync(noMic) ? undefined : '测试麦克风'
  emit({ event: 'permissions', screen: mode !== 'no-screen', accessibility, microphone: micState(), micName })
} else if (cmd === 'record') {
  const out = arg('--out')
  if (!out) {
    emit({ event: 'error', message: 'missing --out' })
    process.exit(2)
  }
  const mic = args.includes('--mic')
  const systemAudio = args.includes('--system-audio')

  if (mode === 'start-timeout') {
    setInterval(() => undefined, 1000)
  } else if (mode === 'start-fail') {
    emit({ event: 'error', message: 'fake start failure' })
    process.exit(2)
  } else {
    // 先把文件写好：崩溃时「已写出的文件」也在
    mkdirSync(out, { recursive: true })
    for (const f of ['screen.mp4', 'meta.json']) copyFileSync(join(fixture, f), join(out, f))
    writeFileSync(join(out, 'cursor.jsonl'), cursorJsonl())
    emit({
      event: 'started',
      out,
      fps: 60,
      systemAudio,
      mic,
      pixelWidth: 2560,
      pixelHeight: 1600,
      scale: 2,
      mode: args.includes('--window') ? 'window' : 'display'
    })

    let finished = false
    const finish = (reason) => {
      if (finished) return
      finished = true
      emit({
        event: 'stopped',
        reason,
        files: { screen: join(out, 'screen.mp4'), cursor: join(out, 'cursor.jsonl'), meta: join(out, 'meta.json') }
      })
      process.exit(0)
    }

    if (mode === 'warning' || !accessibility) emit({ event: 'warning', message: 'no accessibility permission: clicks not recorded' })
    if (mode === 'mic' || mic) setInterval(() => emit({ event: 'level', mic: -30 }), 50)
    if (mode === 'crash') setTimeout(() => process.exit(1), Number(process.env.FAKE_RECORDER_CRASH_AFTER_MS ?? 300))
    if (mode === 'auto-stop') {
      setTimeout(() => {
        emit({ event: 'error', message: 'window closed' })
        finish('window-closed')
      }, 400)
    }
    if (mode === 'error-stop') {
      setTimeout(
        () => finish('error:Error Domain=com.apple.ScreenCaptureKit.SCStreamErrorDomain Code=-3805 "application connection being interrupted"'),
        Number(process.env.FAKE_RECORDER_ERROR_AFTER_MS ?? 300)
      )
    }
    if (mode === 'stop-hang' || mode === 'stop-deaf') setInterval(() => undefined, 1000)
    if (mode === 'stop-deaf') process.on('SIGTERM', () => undefined)

    // stdin：读到 stop 或 EOF 收尾（除非装作卡住）
    let buf = ''
    process.stdin.setEncoding('utf8')
    process.stdin.on('data', (chunk) => {
      buf += chunk
      let i
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim()
        buf = buf.slice(i + 1)
        if (line === 'stop' && mode !== 'stop-hang' && mode !== 'stop-deaf') finish('stdin')
      }
    })
    process.stdin.on('end', () => {
      if (mode !== 'stop-hang' && mode !== 'stop-deaf') finish('stdin-eof')
    })
  }
} else {
  emit({ event: 'error', message: `unknown command ${cmd}` })
  process.exit(2)
}
