import type { ClickEvent, CursorSample, Telemetry } from '../types'

/** 测试辅助：生成合成轨迹。 */

export interface ClickGroupSpec {
  /** 第一次点击的时间 */
  t: number
  /** 组内点击位置，依次相隔 gap 秒 */
  points: Array<{ x: number; y: number }>
  gap?: number
}

/**
 * 合成轨迹：采样率 hz，从 0 到 duration，鼠标在各点击之间做线性移动，
 * 每个点击在时间点到达位置（down 后 0.08s up）。
 */
export function synthTelemetry(
  duration: number,
  groups: ClickGroupSpec[],
  hz = 120,
  start = { x: 100, y: 100 }
): Telemetry {
  const waypoints: Array<{ t: number; x: number; y: number }> = [{ t: 0, ...start }]
  const clicks: ClickEvent[] = []
  for (const g of groups) {
    const gap = g.gap ?? 0.5
    g.points.forEach((p, i) => {
      const t = g.t + i * gap
      waypoints.push({ t, x: p.x, y: p.y })
      clicks.push({ t, type: 'down', button: 0, x: p.x, y: p.y, buttons: 1 })
      clicks.push({ t: t + 0.08, type: 'up', button: 0, x: p.x, y: p.y, buttons: 0 })
    })
  }
  waypoints.sort((a, b) => a.t - b.t)
  const last = waypoints[waypoints.length - 1]
  waypoints.push({ t: Math.max(duration, last.t + 0.2), x: last.x, y: last.y })

  const n = Math.floor(duration * hz) + 1
  const samples: CursorSample[] = new Array(n)
  let k = 0
  for (let i = 0; i < n; i++) {
    const t = i / hz
    while (k + 1 < waypoints.length - 1 && waypoints[k + 1].t <= t) k++
    const a = waypoints[k]
    const b = waypoints[k + 1]
    const f = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1
    samples[i] = { t, x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, buttons: 0 }
  }
  clicks.sort((a, b) => a.t - b.t)
  return { samples, clicks, windowFrames: [], keys: [], cursorImages: [], shapes: [], scrolls: [] }
}

/** 只有鼠标缓慢漂移、没有点击、没有长停留的轨迹（每 0.3s 移动超过阈值）。 */
export function synthRestless(duration: number, hz = 120): Telemetry {
  const samples: CursorSample[] = []
  const n = Math.floor(duration * hz) + 1
  for (let i = 0; i < n; i++) {
    const t = i / hz
    samples.push({ t, x: 200 + t * 300, y: 300 + Math.sin(t * 5) * 100, buttons: 0 })
  }
  return { samples, clicks: [], windowFrames: [], keys: [], cursorImages: [], shapes: [], scrolls: [] }
}

/** 序列化成 cursor.jsonl 文本（用于解析性能测试）。 */
export function toJsonl(tel: Telemetry): string {
  const parts: string[] = []
  for (const s of tel.samples)
    parts.push(`{"t":${s.t.toFixed(4)},"x":${s.x.toFixed(2)},"y":${s.y.toFixed(2)},"buttons":${s.buttons}}`)
  for (const c of tel.clicks)
    parts.push(
      `{"t":${c.t.toFixed(4)},"type":"${c.type}","button":${c.button},"x":${c.x.toFixed(2)},"y":${c.y.toFixed(2)},"buttons":${c.buttons}}`
    )
  return parts.join('\n') + '\n'
}
