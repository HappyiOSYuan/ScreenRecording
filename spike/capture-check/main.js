'use strict';
const { app, BrowserWindow, ipcMain, desktopCapturer, screen, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { spawn, execFile } = require('child_process');

// Feature flags: electron.d.ts (v45.8.0) documents NO macOS loopback flag and says
// `audio: 'loopback'` is Windows-only. These two Chromium feature names are enabled
// speculatively (unknown names are ignored by Chromium); see README.
app.commandLine.appendSwitch(
  'enable-features',
  'MacLoopbackAudioForScreenShare,MacSckSystemAudioLoopbackOverride,MacCatapLoopbackAudioForCast'
);

const RESULTS = path.join(__dirname, 'results');
const FFMPEG = '/opt/homebrew/bin/ffmpeg';
fs.mkdirSync(RESULTS, { recursive: true });

let win = null;
let hookStatus = { started: false, error: null, events: 0 };
let currentVariant = 'A';
const allReports = {}; // variant -> raw result

function primaryDisplay() { return screen.getPrimaryDisplay(); }

async function getPrimarySource() {
  const d = primaryDisplay();
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
  return sources.find((s) => String(s.display_id) === String(d.id)) || sources[0];
}

// Same handler for A and B. Tries system loopback audio; falls back to video-only.
function registerDisplayMediaHandler() {
  session.defaultSession.setDisplayMediaRequestHandler(
    async (_request, callback) => {
      const src = await getPrimarySource();
      try {
        callback({ video: src, audio: 'loopback' });
      } catch (e) {
        sendLog('loopback audio rejected by callback: ' + e.message + ' -> video only');
        callback({ video: src });
      }
    },
    { useSystemPicker: false }
  );
  session.defaultSession.setPermissionRequestHandler((_wc, _perm, cb) => cb(true));
  session.defaultSession.setPermissionCheckHandler(() => true);
}

function sendLog(msg) { console.log('[main]', msg); }

function startHook() {
  let uIOhook;
  try {
    ({ uIOhook } = require('uiohook-napi'));
  } catch (e) {
    hookStatus.error = 'uiohook-napi failed to load: ' + e.message;
    return;
  }
  const fwd = (type) => (e) => {
    hookStatus.events++;
    if (win && !win.isDestroyed()) {
      win.webContents.send('hook', { type, t: Date.now(), x: e.x, y: e.y, button: e.button });
    }
  };
  uIOhook.on('mousemove', fwd('mousemove'));
  uIOhook.on('mousedown', fwd('mousedown'));
  uIOhook.on('mouseup', fwd('mouseup'));
  try {
    uIOhook.start();
    hookStatus.started = true;
  } catch (e) {
    hookStatus.error = 'uiohook start failed: ' + e.message;
  }
}

function createWindow() {
  const wa = primaryDisplay().workArea;
  win = new BrowserWindow({
    x: wa.x, y: wa.y, width: wa.width, height: wa.height,
    backgroundColor: '#ffffff',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile('index.html');
  win.webContents.on('console-message', (_e, _l, msg) => console.log('[renderer]', msg));
}

ipcMain.handle('info', () => {
  const d = primaryDisplay();
  return {
    electron: process.versions.electron, chrome: process.versions.chrome, platform: process.platform,
    display: { id: d.id, bounds: d.bounds, scaleFactor: d.scaleFactor, size: d.size },
    hook: hookStatus,
  };
});
ipcMain.handle('primary-source', async () => { const s = await getPrimarySource(); return { id: s.id, name: s.name, display_id: s.display_id }; });
ipcMain.handle('cursor-info', () => {
  const d = primaryDisplay();
  return {
    cursor: screen.getCursorScreenPoint(), bounds: d.bounds, scaleFactor: d.scaleFactor,
    content: win.getContentBounds(),
  };
});
ipcMain.handle('set-variant', (_e, v) => { currentVariant = v; });
ipcMain.handle('play-sound', () => {
  // 3 plays, ~1 s apart
  for (let i = 0; i < 3; i++) {
    setTimeout(() => spawn('afplay', ['/System/Library/Sounds/Glass.aiff'], { stdio: 'ignore' }), i * 1000);
  }
  return Date.now();
});
ipcMain.handle('save-file', (_e, name, buf) => {
  const p = path.join(RESULTS, path.basename(name));
  fs.writeFileSync(p, Buffer.from(buf));
  return p;
});
ipcMain.handle('volume-detect', (_e, name) => new Promise((resolve) => {
  const p = path.join(RESULTS, path.basename(name));
  execFile(FFMPEG, ['-hide_banner', '-i', p, '-af', 'volumedetect', '-f', 'null', '-'], (err, _o, stderr) => {
    const grab = (k) => { const m = new RegExp(k + ':\\s*(-?[\\d.]+|-inf) dB').exec(stderr || ''); return m ? m[1] : null; };
    const noAudio = /does not contain any stream|Stream specifier|matches no streams/.test(stderr || '') || !/Audio:/.test(stderr || '');
    resolve({ file: p, max_volume_db: grab('max_volume'), mean_volume_db: grab('mean_volume'), hasAudioStream: !noAudio, err: err ? String(err.message).slice(0, 200) : null });
  });
}));

ipcMain.handle('save-report', (_e, variant, data) => {
  allReports[variant] = data;
  hookStatus.events = hookStatus.events; // keep reference
  const full = { generatedAt: new Date().toISOString(), electron: process.versions.electron, hook: hookStatus, variants: allReports };
  fs.writeFileSync(path.join(RESULTS, 'report.json'), JSON.stringify(full, null, 2));
  fs.writeFileSync(path.join(RESULTS, 'report.md'), buildMarkdown(full));
  return path.join(RESULTS, 'report.md');
});

function f(n, d = 1) { return n == null || Number.isNaN(n) ? 'n/a' : Number(n).toFixed(d); }

function buildMarkdown(full) {
  const V = full.variants;
  const L = [];
  L.push('# capture-check 结果', '', `时间: ${full.generatedAt}  Electron ${full.electron}`, '');
  L.push('## Q1 系统光标能否不进入画面');
  for (const k of ['A', 'B', 'C']) {
    const r = V[k]; if (!r) { L.push(`- ${k}: 未运行`); continue; }
    if (r.error) { L.push(`- ${k}: 出错 - ${r.error}`); continue; }
    const c = r.cursor || {};
    L.push(`- ${k}: **${c.verdict || 'n/a'}** (非白像素 ${c.darkPixels}/${c.cropPixels}, 阈值 ${c.threshold}); settings.cursor=${JSON.stringify(r.settings && r.settings.cursor)}; 分辨率 ${r.settings && r.settings.width}x${r.settings && r.settings.height}@${r.settings && r.settings.frameRate}`);
    L.push(`  - 证据: results/${k}-frame.png, results/${k}-crop.png`);
  }
  L.push('', '## Q2 系统音频能否捕获');
  for (const k of ['A', 'B']) {
    const r = V[k]; if (!r) { L.push(`- ${k}: 未运行`); continue; }
    if (r.error) { L.push(`- ${k}: 出错 - ${r.error}`); continue; }
    const a = r.audio || {};
    L.push(`- ${k}: **${a.verdict || 'n/a'}**; 音轨=${a.hasTrack}; 静音基线峰值RMS=${f(a.baselinePeakRms, 5)}, 播放期峰值RMS=${f(a.soundPeakRms, 5)}; ffmpeg max_volume=${a.volumedetect && a.volumedetect.max_volume_db} dB`);
    L.push(`  - 证据: results/${k}.webm`);
  }
  L.push('', '## Q3 uiohook 与画面对齐');
  const h = full.hook;
  L.push(`- uiohook: started=${h.started}${h.error ? ', 错误=' + h.error : ''}, 累计事件=${h.events}` + (h.started && !h.events ? ' (未收到事件: 很可能缺少辅助功能权限)' : ''));
  const a = V.A && V.A.latency;
  if (a) {
    L.push(`- mousemove 速率: ${f(a.moveRateHz)} 次/秒 (移动期间)`);
    L.push(`- captureTime 可用: ${a.captureTimeAvailable}; 使用的时间源: ${a.timeSource}`);
    L.push(`- 有效点击 ${a.clicks.length} 次`);
    for (const [name, s] of Object.entries(a.stats || {})) L.push(`  - ${name}: mean ${f(s.mean)} ms, stdev ${f(s.stdev)} ms`);
    L.push('  - 逐次: ' + a.clicks.map((c, i) => `#${i + 1}[h→p ${f(c.hookToPaint, 0)}, p→f ${f(c.paintToFrame, 0)}, h→f ${f(c.hookToFrame, 0)}]`).join(' '));
  } else L.push('- 延迟测试: 未运行 (需运行 A)');
  L.push('', '完整原始数据: results/report.json');
  return L.join('\n') + '\n';
}

app.whenReady().then(() => {
  registerDisplayMediaHandler();
  startHook();
  createWindow();
  console.log('[main] ready; hook =', JSON.stringify(hookStatus), 'electron', process.versions.electron);
});
app.on('window-all-closed', () => {
  try { require('uiohook-napi').uIOhook.stop(); } catch (_) {}
  app.quit();
});
