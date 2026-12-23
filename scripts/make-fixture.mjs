// 生成导出测试素材 tests/fixtures/rec-synthetic/：screen.mp4（可变帧率）、cursor.jsonl、meta.json。
// 只在需要重新生成素材时运行：npm run fixture（依赖 /opt/homebrew/bin/ffmpeg）。
import { execFileSync } from 'node:child_process'
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const dir = join(root, 'tests', 'fixtures', 'rec-synthetic')
const FFMPEG = '/opt/homebrew/bin/ffmpeg'
const FFPROBE = '/opt/homebrew/bin/ffprobe'

const W = 2560
const H = 1600
const DURATION = 6
const GAP_START = 2
const GAP_END = 3
const FIRST_FRAME_PTS = 12345.678

mkdirSync(dir, { recursive: true })

// 画面：testsrc2 30fps，2–3 秒之间的帧用 select 丢掉并保留原时间戳 → 可变帧率；
// 音频：1kHz 正弦波 AAC 48kHz 立体声。
const out = join(dir, 'screen.mp4')
execFileSync(
  FFMPEG,
  [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    `testsrc2=size=${W}x${H}:rate=30:duration=${DURATION}`,
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=1000:sample_rate=48000:duration=${DURATION}`,
    '-vf',
    `select='lt(t,${GAP_START})+gte(t,${GAP_END})',format=yuv420p`,
    '-fps_mode',
    'passthrough',
    '-c:v',
    'libx264',
    '-profile:v',
    'high',
    '-bf',
    '0',
    '-b:v',
    '2M',
    '-maxrate',
    '3M',
    '-bufsize',
    '4M',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-movflags',
    '+faststart',
    out
  ],
  { stdio: 'inherit' }
)

// 确认确实有 >= 0.9 秒的帧间隔
const probe = execFileSync(FFPROBE, [
  '-v',
  'error',
  '-select_streams',
  'v:0',
  '-show_entries',
  'frame=pts_time',
  '-of',
  'csv=p=0',
  out
])
  .toString()
  .trim()
  .split('\n')
  .map((l) => Number(l.split(',')[0]))
let maxGap = 0
for (let i = 1; i < probe.length; i++) maxGap = Math.max(maxGap, probe[i] - probe[i - 1])
if (maxGap < 0.9) throw new Error(`可变帧率空档不足：最大帧间隔 ${maxGap}s`)

// 光标：120Hz，从左上划到右下（smoothstep），1.5s、4s 各点击一次
const HZ = 120
const x0 = 120
const y0 = 100
const x1 = W - 200
const y1 = H - 160
const pos = (t) => {
  const u = Math.min(1, Math.max(0, t / DURATION))
  const s = u * u * (3 - 2 * u)
  return { x: Math.round((x0 + (x1 - x0) * s) * 100) / 100, y: Math.round((y0 + (y1 - y0) * s) * 100) / 100 }
}
const clicks = [
  { down: 1.5, up: 1.6 },
  { down: 4, up: 4.1 }
]
const pressedAt = (t) => clicks.some((c) => t >= c.down && t < c.up)
const lines = []
const n = Math.round(DURATION * HZ)
for (let i = 0; i <= n; i++) {
  const t = Math.round((i / HZ) * 1e6) / 1e6
  const p = pos(t)
  lines.push({ t, x: p.x, y: p.y, buttons: pressedAt(t) ? 1 : 0 })
}
for (const c of clicks) {
  const pd = pos(c.down)
  const pu = pos(c.up)
  lines.push({ t: c.down, type: 'down', button: 'left', x: pd.x, y: pd.y, buttons: 1 })
  lines.push({ t: c.up, type: 'up', button: 'left', x: pu.x, y: pu.y, buttons: 0 })
}
lines.sort((a, b) => a.t - b.t)
writeFileSync(join(dir, 'cursor.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n')

const meta = {
  displayID: 1,
  sizePoints: { w: W / 2, h: H / 2 },
  sizePixels: { w: W, h: H },
  scale: 2,
  fps: 60,
  showsCursor: false,
  codec: 'h264',
  mode: 'display',
  excludedApp: false,
  windowClosed: false,
  clickTap: true,
  clickEvents: clicks.length * 2,
  firstFramePTS: FIRST_FRAME_PTS,
  durationSec: DURATION,
  cursorSamples: n + 1,
  frames: probe.length,
  droppedBackpressure: 0,
  systemAudioSamples: DURATION * 48000,
  micAudioSamples: 0
}
writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2) + '\n')

// 纯灰画面：光标界面测试用，画面上只有背景和光标，便于按像素判断
execFileSync(FFMPEG, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x808080:s=${W}x${H}:r=10:d=${DURATION}`, '-vf', 'format=yuv420p', '-c:v', 'libx264', '-profile:v', 'high', '-bf', '0', '-g', '10', '-movflags', '+faststart', join(root, 'tests', 'fixtures', 'gray.mp4')], { stdio: 'inherit' })

process.stdout.write(
  `fixture -> ${dir}\n  screen.mp4 ${statSync(out).size} bytes, frames ${probe.length}, max gap ${maxGap.toFixed(3)}s\n`
)
