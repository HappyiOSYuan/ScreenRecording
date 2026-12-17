'use strict';
const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const logEl = $('log');
function log(...a) {
  const s = a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  logEl.textContent += s + '\n'; logEl.scrollTop = logEl.scrollHeight; console.log(s);
}

let hookMoves = [];  // timestamps of uiohook mousemove
let hookDowns = [];  // pending mousedown events
$('bA').onclick = () => runOne('A'); $('bB').onclick = () => runOne('B'); $('bC').onclick = () => runOne('C');
$('bAll').onclick = async () => { for (const v of ['A', 'B', 'C']) await runOne(v); };

window.api.onHook((ev) => {
  if (ev.type === 'mousemove') hookMoves.push(ev.t);
  else if (ev.type === 'mousedown') { hookDowns.push(ev); if (onHookDown) onHookDown(ev); }
});
window.api.onHookStatus((s) => log('hook status', s));
let onHookDown = null;

window.api.info().then((i) => {
  log('electron', i.electron, 'chrome', i.chrome, 'display', i.display);
  if (!i.hook.started) $('msg').textContent = 'uiohook 未启动: ' + (i.hook.error || '未知') + ' (检查「辅助功能」权限)';
  else log('uiohook started (若移动鼠标后没有 mousemove 事件，请检查「辅助功能」权限)');
});

function stats(a) {
  if (!a.length) return null;
  const mean = a.reduce((x, y) => x + y, 0) / a.length;
  const sd = Math.sqrt(a.reduce((x, y) => x + (y - mean) ** 2, 0) / a.length);
  return { mean, stdev: sd, n: a.length };
}

async function getStream(variant) {
  if (variant === 'A') return navigator.mediaDevices.getDisplayMedia({ video: { cursor: 'never', frameRate: 60 }, audio: true });
  if (variant === 'B') return navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 60 }, audio: true });
  const src = await window.api.primarySource();
  log('C source', src);
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: { mandatory: { chromeMediaSource: 'desktop', chromeMediaSourceId: src.id } },
  });
}

function nextFrame(video) {
  return new Promise((res) => video.requestVideoFrameCallback((now, meta) => res(meta)));
}

// Q1: grab a frame, crop around the cursor, count non-white pixels
async function cursorCheck(variant, video) {
  const ci = await window.api.cursorInfo();
  const fw = video.videoWidth, fh = video.videoHeight;
  const cv = document.createElement('canvas'); cv.width = fw; cv.height = fh;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.drawImage(video, 0, 0, fw, fh);
  const px = Math.round((ci.cursor.x - ci.bounds.x) / ci.bounds.width * fw);
  const py = Math.round((ci.cursor.y - ci.bounds.y) / ci.bounds.height * fh);
  const S = 96, x0 = Math.max(0, Math.min(fw - S, px - S / 2)), y0 = Math.max(0, Math.min(fh - S, py - S / 2));
  const data = cx.getImageData(x0, y0, S, S).data;
  let dark = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] < 200 || data[i + 1] < 200 || data[i + 2] < 200) dark++;
  const crop = document.createElement('canvas'); crop.width = S; crop.height = S;
  crop.getContext('2d').putImageData(cx.getImageData(x0, y0, S, S), 0, 0);
  const toBuf = async (c) => (await new Promise((r) => c.toBlob(r, 'image/png'))).arrayBuffer();
  const fPath = await window.api.saveFile(variant + '-frame.png', await toBuf(cv));
  const cPath = await window.api.saveFile(variant + '-crop.png', await toBuf(crop));
  const threshold = 20;
  return {
    cursorDip: ci.cursor, framePx: { x: px, y: py }, frameSize: { w: fw, h: fh }, displayBounds: ci.bounds, scaleFactor: ci.scaleFactor,
    cropRect: { x: x0, y: y0, size: S }, darkPixels: dark, cropPixels: S * S, threshold,
    verdict: dark > threshold ? 'cursor present' : 'cursor absent', frameFile: fPath, cropFile: cPath,
  };
}

// Q2: WebAudio level comparison + MediaRecorder
async function audioTest(variant, stream) {
  const tracks = stream.getAudioTracks();
  const res = { hasTrack: tracks.length > 0 };
  if (!tracks.length) { res.verdict = 'no audio track -> system audio NOT captured'; return res; }
  res.settings = tracks[0].getSettings();
  res.capabilities = tracks[0].getCapabilities ? tracks[0].getCapabilities() : null;
  const ac = new AudioContext(); await ac.resume();
  const an = ac.createAnalyser(); an.fftSize = 2048;
  ac.createMediaStreamSource(new MediaStream([tracks[0]])).connect(an);
  const buf = new Float32Array(an.fftSize);
  let peak = 0, stop = false;
  const sampler = (async () => {
    while (!stop) { an.getFloatTimeDomainData(buf); let s = 0; for (const v of buf) s += v * v; const r = Math.sqrt(s / buf.length); if (r > peak) peak = r; await sleep(40); }
  })();
  // record 6 s: 1.5 s baseline + sound window
  const rec = new MediaRecorder(stream, { mimeType: 'video/webm' });
  const chunks = []; rec.ondataavailable = (e) => chunks.push(e.data);
  const recDone = new Promise((r) => (rec.onstop = r));
  rec.start(500);
  await sleep(1500);
  const baseline = peak; peak = 0;
  await window.api.playSound();
  await sleep(4500);
  const soundPeak = peak; stop = true; await sampler; rec.stop(); await recDone; ac.close();
  const file = variant + '.webm';
  await window.api.saveFile(file, await new Blob(chunks, { type: 'video/webm' }).arrayBuffer());
  const vd = await window.api.volumeDetect(file);
  res.baselinePeakRms = baseline; res.soundPeakRms = soundPeak; res.volumedetect = vd; res.file = 'results/' + file;
  const rises = soundPeak > 0.002 && soundPeak > baseline * 3;
  res.verdict = rises ? 'system audio captured' : 'system audio NOT captured (level did not rise)';
  return res;
}

// Q3: click -> paint -> captured frame latency (run during A)
async function latencyTest(video, stream) {
  const box = $('box');
  const ci = await window.api.cursorInfo();
  const fw = video.videoWidth, fh = video.videoHeight;
  const r = box.getBoundingClientRect();
  // content origin inside display, DIP -> frame px
  const sx = fw / ci.bounds.width, sy = fh / ci.bounds.height;
  const bx = Math.round((ci.content.x - ci.bounds.x + r.left) * sx), by = Math.round((ci.content.y - ci.bounds.y + r.top) * sy);
  const bw = Math.round(r.width * sx), bh = Math.round(r.height * sy);
  const cv = document.createElement('canvas'); cv.width = 32; cv.height = 32;
  const cx = cv.getContext('2d', { willReadFrequently: true });
  let captureTimeSeen = false, usedMeta = 0, usedWall = 0;
  const clicks = [];
  let active = null; // {tHook, tPaint, tFrame}
  const moveStart = Date.now();
  hookMoves = [];

  onHookDown = (ev) => {
    if (active || clicks.length >= 5) return;
    const a = { tHook: ev.t, tPaint: null, tFrame: null, src: null };
    active = a;
    box.classList.add('black');
    requestAnimationFrame(() => { a.tPaint = Date.now(); });
    setTimeout(() => { box.classList.remove('black'); }, 300);
    setTimeout(() => { if (active === a) { if (a.tFrame != null && a.tPaint != null) clicks.push(a); active = null; } }, 600);
  };

  let running = true;
  const onFrame = (_now, meta) => {
    if (!running) return;
    const wall = Date.now();
    if (meta.captureTime != null) captureTimeSeen = true;
    if (active && active.tPaint != null && active.tFrame == null) {
      cx.drawImage(video, bx, by, bw, bh, 0, 0, 32, 32);
      const d = cx.getImageData(0, 0, 32, 32).data; let lum = 0;
      for (let i = 0; i < d.length; i += 4) lum += (d[i] + d[i + 1] + d[i + 2]) / 3;
      lum /= 1024;
      if (lum < 80) {
        if (meta.captureTime != null) { active.tFrame = performance.timeOrigin + meta.captureTime; active.src = 'captureTime'; usedMeta++; }
        else { active.tFrame = wall; active.src = 'wallclock'; usedWall++; }
      }
    }
    video.requestVideoFrameCallback(onFrame);
  };
  video.requestVideoFrameCallback(onFrame);

  $('msg').textContent = '现在请在白色区域点击 5 次 (间隔约 1 秒), 并在点击前先移动鼠标几秒';
  const t0 = Date.now();
  while (clicks.length < 5 && Date.now() - t0 < 30000) await sleep(200);
  running = false; onHookDown = null; $('msg').textContent = '';

  // mousemove rate: mean events per second over seconds that had any movement
  const bins = {};
  for (const t of hookMoves) if (t >= moveStart) { const b = Math.floor(t / 1000); bins[b] = (bins[b] || 0) + 1; }
  const active_bins = Object.values(bins).filter((n) => n >= 5);
  const moveRateHz = active_bins.length ? active_bins.reduce((a, b) => a + b, 0) / active_bins.length : (hookMoves.length ? hookMoves.length / 5 : 0);

  const rows = clicks.map((c) => ({
    tHook: c.tHook, tPaint: c.tPaint, tFrame: c.tFrame, timeSource: c.src,
    hookToPaint: c.tPaint - c.tHook, paintToFrame: c.tFrame - c.tPaint, hookToFrame: c.tFrame - c.tHook,
  }));
  return {
    clicks: rows, captureTimeAvailable: captureTimeSeen,
    timeSource: usedMeta && !usedWall ? 'captureTime' : usedWall && !usedMeta ? 'wallclock' : (usedMeta ? 'mixed' : 'none'),
    moveRateHz, moveEventsTotal: hookMoves.length, sampleRegion: { bx, by, bw, bh },
    stats: rows.length ? { 'hook->paint': stats(rows.map((x) => x.hookToPaint)), 'paint->frame': stats(rows.map((x) => x.paintToFrame)), 'hook->frame': stats(rows.map((x) => x.hookToFrame)) } : {},
  };
}

async function runOne(variant) {
  document.querySelectorAll('button').forEach((b) => (b.disabled = true));
  const result = { variant, startedAt: new Date().toISOString() };
  let stream;
  try {
    await window.api.setVariant(variant);
    for (let i = 3; i > 0; i--) { $('msg').textContent = `${variant}: ${i} 秒后开始, 请把鼠标放在白色区域正中间并保持不动`; await sleep(1000); }
    $('msg').textContent = variant + ': 采集中...';
    stream = await getStream(variant);
    const vt = stream.getVideoTracks()[0];
    result.settings = vt.getSettings();
    result.capabilities = vt.getCapabilities ? vt.getCapabilities() : null;
    result.audioTrackCount = stream.getAudioTracks().length;
    log(variant, 'video settings', result.settings);
    log(variant, 'video capabilities', result.capabilities);
    log(variant, 'audio tracks', result.audioTrackCount, stream.getAudioTracks().map((t) => t.getSettings()));
    const video = $('prev'); video.srcObject = stream; await video.play();
    await nextFrame(video); await sleep(2000); await nextFrame(video);
    result.cursor = await cursorCheck(variant, video);
    log(variant, 'cursor:', result.cursor.verdict, result.cursor.darkPixels + '/' + result.cursor.cropPixels);
    if (variant !== 'C') {
      result.audio = await audioTest(variant, stream);
      log(variant, 'audio:', result.audio.verdict, 'baseline', result.audio.baselinePeakRms, 'sound', result.audio.soundPeakRms, result.audio.volumedetect);
    }
    if (variant === 'A') {
      result.latency = await latencyTest(video, stream);
      log('A latency', result.latency.stats, 'captureTime', result.latency.captureTimeAvailable, 'moveRate', result.latency.moveRateHz);
    }
  } catch (e) {
    result.error = e.name + ': ' + e.message; log(variant, 'ERROR', result.error);
  } finally {
    if (stream) stream.getTracks().forEach((t) => t.stop());
    $('prev').srcObject = null;
    const p = await window.api.saveReport(variant, result);
    log('report written', p);
    $('msg').textContent = variant + ' 完成';
    document.querySelectorAll('button').forEach((b) => (b.disabled = false));
  }
}
