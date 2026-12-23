// 用 Electron 离屏渲染菜单栏 / 托盘图标：
//   resources/icon-src/tray.svg       -> resources/tray/trayTemplate(@2x).png        mac 单色模板图 18 / 36
//   同上加圆点（圆点与主体间镂空）     -> resources/tray/trayUpdateTemplate(@2x).png  有新版本
//   resources/icon-src/icon-small.svg 加圆点 -> resources/tray/trayWinUpdate(Dark)(@2x).png  Windows 彩色 16 / 32
// Windows 不带圆点的 trayWin.png 仍由 render-win-icons.cjs 生成。
// 用法：node_modules/.bin/electron scripts/render-tray.cjs
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const root = join(__dirname, '..')
const outDir = join(root, 'resources/tray')
mkdirSync(outDir, { recursive: true })

const svgOf = (name) => readFileSync(join(root, 'resources/icon-src', name), 'utf8')
/** 根元素的属性和内容 */
const split = (svg) => {
  const m = /<svg([^>]*)>([\s\S]*)<\/svg>/.exec(svg)
  return { attrs: m[1], body: m[2] }
}

/** 在右上角挖出一圈透明，再放上圆点。cx/cy/r/ring 按该 SVG 的 viewBox 单位。 */
function withDot(svg, { cx, cy, r, ring, color }) {
  const { attrs, body } = split(svg)
  const [, , w, h] = /viewBox="([^"]+)"/.exec(attrs)[1].split(/\s+/).map(Number)
  return `<svg${attrs}>
    <mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="${w}" height="${h}">
      <rect width="${w}" height="${h}" fill="#fff"/><circle cx="${cx}" cy="${cy}" r="${r + ring}" fill="#000"/>
    </mask>
    <g mask="url(#cut)">${body}</g>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>
  </svg>`
}

async function render(win, svg, size, tmp) {
  const file = join(tmp, 'icon.html')
  writeFileSync(file, `<html><body style="margin:0;background:transparent;overflow:hidden">${svg}</body></html>`)
  await win.loadFile(file)
  win.setContentSize(size, size)
  await win.webContents.executeJavaScript(
    `(()=>{const s=document.querySelector('svg');s.setAttribute('width','${size}');s.setAttribute('height','${size}');s.style.display='block'})()`
  )
  await new Promise((r) => setTimeout(r, 300))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size })
  return img.resize({ width: size, height: size, quality: 'best' }).toPNG()
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 64, height: 64, useContentSize: true, transparent: true, frame: false,
    webPreferences: { zoomFactor: 1 }
  })
  const tmp = mkdtempSync(join(tmpdir(), 'tray-'))
  const emit = async (name, svg, size) => {
    writeFileSync(join(outDir, `${name}.png`), await render(win, svg, size, tmp))
    writeFileSync(join(outDir, `${name}@2x.png`), await render(win, svg, size * 2, tmp))
  }

  const mono = svgOf('tray.svg')
  await emit('trayTemplate', mono, 18)
  // 圆点直径 5、镂空环 1.5（18px 画布）
  await emit('trayUpdateTemplate', withDot(mono, { cx: 15, cy: 3, r: 2.5, ring: 1.5, color: '#000' }), 18)

  // Windows：圆点直径 6、环 1.5（16px 图标），按该 SVG 的 viewBox 换算
  const color = svgOf('icon-small.svg')
  const unit = Number(/viewBox="([^"]+)"/.exec(color)[1].split(/\s+/)[2]) / 16
  const dot = (fill) => withDot(color, { cx: 12.5 * unit, cy: 3.5 * unit, r: 3 * unit, ring: 1.5 * unit, color: fill })
  await emit('trayWinUpdate', dot('#4f46e5'), 16)
  await emit('trayWinUpdateDark', dot('#818cf8'), 16)

  rmSync(tmp, { recursive: true, force: true })
  app.quit()
}).catch((err) => {
  process.stderr.write(`${err && err.stack ? err.stack : err}\n`)
  app.exit(1)
})
