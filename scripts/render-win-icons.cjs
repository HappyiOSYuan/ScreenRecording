// 用 Electron 离屏渲染 SVG，生成 Windows 用的图标：
//   resources/icon-src/icon-small.svg -> resources/tray/trayWin.png (16) / trayWin@2x.png (32)  彩色托盘图标
//   resources/icon-src/icon-1024.svg  -> build/icon.ico（16/32/48/64/128/256）
//   之后再跑 python3 -I scripts/win-ico-compat.py，把 ≤128 的尺寸转成 BMP（Windows 兼容性更好）
// 用法：node_modules/.bin/electron scripts/render-win-icons.cjs
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync, mkdirSync } = require('node:fs')
const { join } = require('node:path')

const root = join(__dirname, '..')
const ICO_SIZES = [16, 32, 48, 64, 128, 256]

async function render(svgPath, sizes) {
  const svg = readFileSync(svgPath, 'utf8')
  const win = new BrowserWindow({
    show: false, width: 64, height: 64, useContentSize: true, transparent: true, frame: false,
    webPreferences: { zoomFactor: 1 }
  })
  const html = `<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`
  await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
  const out = {}
  for (const size of sizes) {
    win.setContentSize(size, size)
    await win.webContents.executeJavaScript(
      `(()=>{const s=document.querySelector('svg');s.setAttribute('width','${size}');s.setAttribute('height','${size}');s.style.display='block'})()`
    )
    await new Promise((r) => setTimeout(r, 300))
    const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size })
    out[size] = img.resize({ width: size, height: size, quality: 'best' }).toPNG()
  }
  win.destroy()
  return out
}

/** ICO 容器：ICONDIR + 每个尺寸一条 ICONDIRENTRY + PNG 数据（Vista 以上都支持 PNG 内嵌）。 */
function buildIco(pngs) {
  const sizes = Object.keys(pngs).map(Number)
  const head = Buffer.alloc(6)
  head.writeUInt16LE(0, 0)
  head.writeUInt16LE(1, 2) // 类型：图标
  head.writeUInt16LE(sizes.length, 4)
  const entries = []
  let offset = 6 + 16 * sizes.length
  for (const size of sizes) {
    const data = pngs[size]
    const e = Buffer.alloc(16)
    e[0] = size >= 256 ? 0 : size
    e[1] = size >= 256 ? 0 : size
    e.writeUInt16LE(1, 4) // planes
    e.writeUInt16LE(32, 6) // 位深
    e.writeUInt32LE(data.length, 8)
    e.writeUInt32LE(offset, 12)
    entries.push(e)
    offset += data.length
  }
  return Buffer.concat([head, ...entries, ...sizes.map((s) => pngs[s])])
}

app.on('window-all-closed', () => undefined) // 中途关掉窗口不要退出
app.whenReady().then(async () => {
  const tray = await render(join(root, 'resources/icon-src/icon-small.svg'), [16, 32])
  mkdirSync(join(root, 'resources/tray'), { recursive: true })
  writeFileSync(join(root, 'resources/tray/trayWin.png'), tray[16])
  writeFileSync(join(root, 'resources/tray/trayWin@2x.png'), tray[32])
  const big = await render(join(root, 'resources/icon-src/icon-1024.svg'), ICO_SIZES)
  mkdirSync(join(root, 'build'), { recursive: true })
  writeFileSync(join(root, 'build/icon.ico'), buildIco(big))
  app.quit()
}).catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : err}\n`)
  app.exit(1)
})
