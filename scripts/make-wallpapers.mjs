// 生成 6 张内置壁纸：把 src/shared/backgrounds.ts 里的 CSS 用 Playwright + 系统 Chrome 渲染成 3840×2400 PNG，
// 输出到 resources/wallpapers/wp-N.png。纯抽象纹理，不用照片。
// 渲染出的 PNG 再逐行选最优滤波器 + zlib 9 级重新压缩（渐变图原始输出超过 2 MB），单张必须 < 2 MB。
// 用法：node --no-warnings scripts/make-wallpapers.mjs
import { mkdirSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'
import { chromium } from '@playwright/test'
import { WALLPAPER_PRESETS } from '../src/shared/backgrounds.ts'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'resources', 'wallpapers')
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
// 视口 800×500、缩放 4.8 → 3840×2400；纹理间距按 800 宽的比例设计
const VIEW = { width: 800, height: 500 }
const SCALE = 4.8
const W = 3840
const H = 2400
const MAX_BYTES = 2 * 1024 * 1024

const CRC = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(8 + data.length + 4)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), 8 + data.length)
  return out
}

const paeth = (a, b, c) => {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
}

/** rgb：W×H×3 的像素；逐行在 None/Sub/Up/Paeth 里挑绝对值和最小的滤波器。 */
function encodePng(rgb) {
  const stride = W * 3
  const raw = Buffer.alloc((stride + 1) * H)
  const cand = [0, 1, 2, 4].map(() => Buffer.alloc(stride))
  for (let y = 0; y < H; y++) {
    const row = y * stride
    for (let x = 0; x < stride; x++) {
      const cur = rgb[row + x]
      const a = x >= 3 ? rgb[row + x - 3] : 0
      const b = y > 0 ? rgb[row - stride + x] : 0
      const c = x >= 3 && y > 0 ? rgb[row - stride + x - 3] : 0
      cand[0][x] = cur
      cand[1][x] = (cur - a) & 255
      cand[2][x] = (cur - b) & 255
      cand[3][x] = (cur - paeth(a, b, c)) & 255
    }
    let best = 0
    let bestSum = Infinity
    for (let k = 0; k < 4; k++) {
      let s = 0
      for (let x = 0; x < stride; x++) s += cand[k][x] < 128 ? cand[k][x] : 256 - cand[k][x]
      if (s < bestSum) {
        bestSum = s
        best = k
      }
    }
    raw[y * (stride + 1)] = [0, 1, 2, 4][best]
    cand[best].copy(raw, y * (stride + 1) + 1)
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(W, 0)
  ihdr.writeUInt32BE(H, 4)
  ihdr[8] = 8
  ihdr[9] = 2 // RGB
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

mkdirSync(outDir, { recursive: true })
const browser = await chromium.launch({ executablePath: CHROME })
try {
  const page = await browser.newPage({ viewport: VIEW, deviceScaleFactor: SCALE })
  for (const p of WALLPAPER_PRESETS) {
    await page.setContent(
      `<!doctype html><html><body style="margin:0"><div style="width:${VIEW.width}px;height:${VIEW.height}px;background:${p.css}"></div></body></html>`
    )
    const shot = (await page.screenshot({ type: 'png' })).toString('base64')
    // 在页面里解码成 RGBA，再取回 RGB
    const rgbaB64 = await page.evaluate(async (b64) => {
      const img = new Image()
      img.src = `data:image/png;base64,${b64}`
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.naturalWidth
      c.height = img.naturalHeight
      const ctx = c.getContext('2d')
      ctx.drawImage(img, 0, 0)
      const d = ctx.getImageData(0, 0, c.width, c.height).data
      const rgb = new Uint8Array((d.length / 4) * 3)
      for (let i = 0, j = 0; i < d.length; i += 4, j += 3) {
        rgb[j] = d[i]
        rgb[j + 1] = d[i + 1]
        rgb[j + 2] = d[i + 2]
      }
      let s = ''
      for (let i = 0; i < rgb.length; i += 0x8000) s += String.fromCharCode(...rgb.subarray(i, i + 0x8000))
      return btoa(s)
    }, shot)
    const rgb = Buffer.from(rgbaB64, 'base64')
    if (rgb.length !== W * H * 3) throw new Error(`${p.file} 尺寸不对：${rgb.length}`)
    const file = join(outDir, p.file)
    writeFileSync(file, encodePng(rgb))
    const size = statSync(file).size
    process.stdout.write(`${p.file}  ${p.name}  ${Math.round(size / 1024)} KB\n`)
    if (size >= MAX_BYTES) throw new Error(`${p.file} 超过 2 MB`)
  }
} finally {
  await browser.close()
}
