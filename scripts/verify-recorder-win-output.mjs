// 校验录制目录（或自测结果目录下的 display/、window/ 子目录）里的 cursor.jsonl 和 meta.json：
// 位置、点击、按键、窗口行用 src/core/telemetry.ts 的 parseCursorJsonl 解析，不允许坏行；
// 光标样式（cursorImage、shape）和滚轮（scroll）行在这里按 docs/PLAN-1.3.md 第 4 节校验；
// meta 里 src/core 要读的字段一个不能少。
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

const KINDS = new Set([
  'arrow',
  'ibeam',
  'pointer',
  'openHand',
  'closedHand',
  'crosshair',
  'notAllowed',
  'resizeEW',
  'resizeNS',
  'resizeNWSE',
  'resizeNESW',
  'custom'
])
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// 校验新增的三种行，其余行原样返回给 parseCursorJsonl
function checkNewLines(dir, text, scale) {
  const rest = []
  let images = 0
  let shapes = 0
  let scrolls = 0
  let lastShape
  let lastT = -Infinity
  text.split('\n').forEach((line, i) => {
    if (line.trim() === '') return
    let o
    try {
      o = JSON.parse(line)
    } catch {
      rest.push(line)
      return
    }
    const bad = (why) => fail(dir, `cursor.jsonl 第 ${i + 1} 行 ${why}`)
    if (num(o?.t)) {
      if (o.t < lastT) bad('没有按 t 排序')
      lastT = o.t
    }
    if (!['cursorImage', 'shape', 'scroll'].includes(o?.type)) {
      rest.push(line)
      return
    }
    if (!num(o.t)) bad('t 不是数字')
    if (o.type === 'cursorImage') {
      if (o.id !== images) bad(`图像 id=${o.id}，应为 ${images}`)
      images++
      if (!KINDS.has(o.kind)) bad(`kind 不认识: ${o.kind}`)
      if (!(num(o.w) && num(o.h) && o.w > 0 && o.h > 0 && num(o.hx) && num(o.hy) && o.hx >= 0 && o.hy >= 0)) bad('宽高或热点不对')
      if (o.kind !== 'custom') {
        if ('png' in o) bad(`${o.kind} 不应带 png`)
        return
      }
      const png = typeof o.png === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(o.png) ? Buffer.from(o.png, 'base64') : null
      if (!png || png.length < 24 || !png.subarray(0, 8).equals(PNG_SIGNATURE)) return bad('png 缺失或不是 PNG')
      const pw = png.readUInt32BE(16)
      const ph = png.readUInt32BE(20)
      if (pw < 1 || ph < 1 || pw > 256 || ph > 256) bad(`png 尺寸超限 ${pw}x${ph}`)
      if (Math.abs(o.w * scale - pw) > 0.5 || Math.abs(o.h * scale - ph) > 0.5) bad(`宽高 ${o.w}x${o.h} 与 png ${pw}x${ph}、scale ${scale} 对不上`)
    } else if (o.type === 'shape') {
      shapes++
      let state
      if (o.hidden === true && !('id' in o)) state = 'hidden'
      else if (Number.isInteger(o.id) && o.id >= 0 && o.id < images && !('hidden' in o)) state = o.id
      else return bad('shape 既不是已定义的图像 id，也不是 hidden:true')
      if (state === lastShape) bad('样式没有变化却写了一行')
      lastShape = state
    } else {
      scrolls++
      if (!(num(o.x) && num(o.y) && num(o.dx) && num(o.dy) && (o.dx !== 0 || o.dy !== 0))) bad('滚轮字段不对')
    }
  })
  if (shapes === 0) fail(dir, '没有 shape 行（开始录制时应写一次当前样式）')
  if (images > 64) fail(dir, `图像有 ${images} 种，超过 64`)
  return { text: rest.join('\n'), images, shapes, scrolls }
}

for (const dir of dirs) {
  const cursorPath = join(dir, 'cursor.jsonl')
  const metaPath = join(dir, 'meta.json')
  for (const p of [cursorPath, metaPath, join(dir, 'screen.mp4')]) {
    if (!existsSync(p)) fail(dir, `缺少 ${p}`)
  }
  if (!existsSync(cursorPath) || !existsSync(metaPath)) continue

  const meta = JSON.parse(readFileSync(metaPath, 'utf8'))
  const extra = checkNewLines(dir, readFileSync(cursorPath, 'utf8'), meta.scale)
  const t = parseCursorJsonl(extra.text)
  if (t.badLines !== 0) fail(dir, `cursor.jsonl 有 ${t.badLines} 行解析失败`)
  if (t.samples.length < 300) fail(dir, `鼠标位置只有 ${t.samples.length} 行，预期 6 秒约 720 行`)

  const need = {
    codec: (v) => typeof v === 'string',
    cursorSamples: num,
    firstFramePTS: num,
    fps: num,
    frames: num,
    scale: num,
    durationSec: num,
    clockOffsetHostMinusUptime: num,
    cursorShapes: num,
    shapeChanges: num,
    scrollEvents: num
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
  if (meta.cursorShapes !== extra.images) fail(dir, `meta.cursorShapes=${meta.cursorShapes} 与 cursorImage 行数 ${extra.images} 不一致`)
  if (meta.shapeChanges !== extra.shapes) fail(dir, `meta.shapeChanges=${meta.shapeChanges} 与 shape 行数 ${extra.shapes} 不一致`)
  if (meta.scrollEvents !== extra.scrolls) fail(dir, `meta.scrollEvents=${meta.scrollEvents} 与 scroll 行数 ${extra.scrolls} 不一致`)
  console.log(
    `[通过] ${dir}: 位置 ${t.samples.length} 点击 ${t.clicks.length} 按键 ${t.keys.length} 窗口 ${t.windowFrames.length} 图像 ${extra.images} 样式 ${extra.shapes} 滚轮 ${extra.scrolls} 帧 ${meta.frames} 时长 ${meta.durationSec}s`
  )
}
process.exit(failed === 0 ? 0 : 1)
