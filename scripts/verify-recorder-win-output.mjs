// 校验录制目录（或自测结果目录下的 display/、window/ 子目录）里的 cursor.jsonl 和 meta.json：
// 用 src/core/telemetry.ts 的 parseCursorJsonl 解析，不允许坏行；meta 里 src/core 要读的字段一个不能少。
// 用法：node scripts/verify-recorder-win-output.mjs <目录> [...]
// 需要 Node 22.18+（直接运行 .ts，类型会被剥掉）。
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseCursorJsonl } from '../src/core/telemetry.ts'

const dirs = process.argv.slice(2)
if (dirs.length === 0) {
  console.error('用法: node scripts/verify-recorder-win-output.mjs <目录> [...]')
  process.exit(2)
}

const num = (v) => typeof v === 'number' && Number.isFinite(v)
let failed = 0
const fail = (dir, msg) => {
  failed++
  console.error(`[失败] ${dir}: ${msg}`)
}

for (const dir of dirs) {
  const cursorPath = join(dir, 'cursor.jsonl')
  const metaPath = join(dir, 'meta.json')
  for (const p of [cursorPath, metaPath, join(dir, 'screen.mp4')]) {
    if (!existsSync(p)) fail(dir, `缺少 ${p}`)
  }
  if (!existsSync(cursorPath) || !existsSync(metaPath)) continue

  const t = parseCursorJsonl(readFileSync(cursorPath, 'utf8'))
  if (t.badLines !== 0) fail(dir, `cursor.jsonl 有 ${t.badLines} 行解析失败`)
  if (t.samples.length < 300) fail(dir, `鼠标位置只有 ${t.samples.length} 行，预期 6 秒约 720 行`)

  const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  const need = {
    codec: (v) => typeof v === 'string',
    cursorSamples: num,
    firstFramePTS: num,
    fps: num,
    frames: num,
    scale: num,
    durationSec: num,
    clockOffsetHostMinusUptime: num
  }
  for (const [k, ok] of Object.entries(need)) if (!ok(meta[k])) fail(dir, `meta.${k} 缺失或类型不对: ${JSON.stringify(meta[k])}`)
  for (const k of ['sizePixels', 'sizePoints']) {
    if (!meta[k] || !num(meta[k].w) || !num(meta[k].h) || meta[k].w <= 0 || meta[k].h <= 0) fail(dir, `meta.${k} 不对`)
  }
  if (meta.platform !== 'win32') fail(dir, `meta.platform=${meta.platform}`)
  if (!meta.caretSources || !('uia' in meta.caretSources) || !('guithread' in meta.caretSources)) fail(dir, 'meta.caretSources 缺 uia/guithread')
  if (meta.mode === 'window' && t.windowFrames.length < 10) fail(dir, `窗口位置只有 ${t.windowFrames.length} 行`)
  if (meta.cursorSamples !== t.samples.length) fail(dir, `meta.cursorSamples=${meta.cursorSamples} 与 cursor.jsonl 位置行数 ${t.samples.length} 不一致`)
  if (meta.keyEvents !== t.keys.length) fail(dir, `meta.keyEvents=${meta.keyEvents} 与 cursor.jsonl 按键行数 ${t.keys.length} 不一致`)
  console.log(
    `[通过] ${dir}: 位置 ${t.samples.length} 点击 ${t.clicks.length} 按键 ${t.keys.length} 窗口 ${t.windowFrames.length} 帧 ${meta.frames} 时长 ${meta.durationSec}s`
  )
}
process.exit(failed === 0 ? 0 : 1)
