// 生成菜单栏图标（单色 template PNG）：Lucide 的 circle-dot（24×24 网格：
// 圆环 r=10、中心点 r=1，描边 2，圆头）。逐像素超采样渲染，不依赖第三方库。
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const outDir = join(root, 'resources', 'tray')

const SS = 8 // 每像素 SS×SS 个采样点

/** 点 (x,y)（24 网格坐标）是否在图形内：圆环（半径 9..11）或中心实心点（半径 ≤ 2）。 */
function inside(x, y) {
  const d = Math.hypot(x - 12, y - 12)
  return (d >= 9 && d <= 11) || d <= 2
}

function crcTable() {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
}
const CRC = crcTable()
function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const td = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(td))
  return Buffer.concat([len, td, crc])
}

function render(size) {
  const raw = Buffer.alloc(size * (1 + size * 4))
  for (let y = 0; y < size; y++) {
    const row = y * (1 + size * 4)
    raw[row] = 0 // filter: none
    for (let x = 0; x < size; x++) {
      let hit = 0
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const gx = ((x + (sx + 0.5) / SS) / size) * 24
          const gy = ((y + (sy + 0.5) / SS) / size) * 24
          if (inside(gx, gy)) hit++
        }
      }
      const o = row + 1 + x * 4
      raw[o] = 0
      raw[o + 1] = 0
      raw[o + 2] = 0
      raw[o + 3] = Math.round((hit / (SS * SS)) * 255) // 黑色 + alpha，系统按 template 着色
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // 位深
  ihdr[9] = 6 // RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0))
  ])
}

mkdirSync(outDir, { recursive: true })
writeFileSync(join(outDir, 'trayTemplate.png'), render(16))
writeFileSync(join(outDir, 'trayTemplate@2x.png'), render(32))
process.stdout.write(`tray icons -> ${outDir}\n`)
