// 用 Electron 离屏渲染 resources/icon-src/tray.svg -> resources/tray/trayTemplate(@2x).png
// 用法：node_modules/.bin/electron scripts/render-tray.cjs
const { app, BrowserWindow } = require('electron')
const { readFileSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join } = require('node:path')

const root = join(__dirname, '..')
const svg = readFileSync(join(root, 'resources/icon-src/tray.svg'), 'utf8')
const outDir = join(root, 'resources/tray')
mkdirSync(outDir, { recursive: true })

async function capture(win, size) {
  win.setContentSize(size, size)
  await win.webContents.executeJavaScript(
    `document.querySelector('svg').setAttribute('width','${size}');document.querySelector('svg').setAttribute('height','${size}')`
  )
  await new Promise((r) => setTimeout(r, 300))
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: size, height: size })
  return img.resize({ width: size, height: size, quality: 'best' }).toPNG()
}

app.whenReady().then(async () => {
  const win = new BrowserWindow({
    show: false, width: 18, height: 18, useContentSize: true, transparent: true, frame: false,
    webPreferences: { zoomFactor: 1 }
  })
  const tmp = mkdtempSync(join(tmpdir(), 'tray-'))
  const file = join(tmp, 'tray.html')
  writeFileSync(file, `<html><body style="margin:0;background:transparent">${svg}</body></html>`)
  await win.loadFile(file)
  writeFileSync(join(outDir, 'trayTemplate.png'), await capture(win, 18))
  writeFileSync(join(outDir, 'trayTemplate@2x.png'), await capture(win, 36))
  rmSync(tmp, { recursive: true, force: true })
  app.quit()
})
