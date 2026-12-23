// 假录制程序写的 cursor.jsonl（格式见 native/recorder/PROTOCOL.md），含光标图像、样式和滚轮三种行。
// 6 秒：0–0.6s 移到画面中央，停到 5s，再移开；5.5s 点击一次。
// 样式每 0.25s 换一种（0.6s 起），3.35s 起是自定义图像；4.2–4.6s 应用隐藏光标。

/** 自定义光标：48×32 纯品红 PNG，按 24×16 点画，热点 (18, 4) */
export const CUSTOM = {
  w: 24,
  h: 16,
  hx: 18,
  hy: 4,
  png: 'iVBORw0KGgoAAAANSUhEUgAAADAAAAAgCAYAAABU1PscAAAANUlEQVR42u3PMQ0AAAwDoPo33WnouYQDAaRpP4uAgICAgICAgICAgICAgICAgICAgICAwOoAp9DvAGpUbdIAAAAASUVORK5CYII='
}

export const KINDS = [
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
]

/** 第 i 种样式开始的时刻（秒） */
export const shapeStart = (i) => (i === 0 ? 0 : 0.6 + i * 0.25)
export const HIDDEN = { from: 4.2, to: 4.6 }
/** 静止时光标所在的源像素位置 */
export const REST = { x: 1280, y: 800 }

function position(t) {
  const lerp = (a, b, u) => a + (b - a) * u
  if (t < 0.6) return { x: lerp(600, REST.x, t / 0.6), y: lerp(500, REST.y, t / 0.6) }
  if (t <= 5) return { ...REST }
  return { x: lerp(REST.x, 1900, t - 5), y: lerp(REST.y, 1100, t - 5) }
}

export function cursorJsonl() {
  const lines = []
  for (let i = 0; i <= 720; i++) {
    const t = i / 120
    lines.push({ t, ...position(t), buttons: t >= 5.5 && t < 5.6 ? 1 : 0 })
  }
  lines.push({ t: 5.5, type: 'down', button: 'left', ...position(5.5), buttons: 1 })
  lines.push({ t: 5.6, type: 'up', button: 'left', ...position(5.6), buttons: 0 })
  KINDS.forEach((kind, id) => {
    const t = shapeStart(id)
    const size = kind === 'custom' ? CUSTOM : { w: 24, h: 24, hx: 12, hy: 12 }
    lines.push({ t, type: 'cursorImage', id, kind, ...size })
    lines.push({ t, type: 'shape', id })
  })
  lines.push({ t: HIDDEN.from, type: 'shape', hidden: true })
  lines.push({ t: HIDDEN.to, type: 'shape', id: KINDS.length - 1 })
  lines.push({ t: 5.2, type: 'scroll', ...position(5.2), dx: 0, dy: -12 })
  lines.sort((a, b) => a.t - b.t)
  return lines.map((l) => JSON.stringify(l)).join('\n') + '\n'
}
