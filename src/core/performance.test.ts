import { describe, expect, it } from 'vitest'
import type { ClickEvent, CursorSample } from './types'
import { toJsonl } from './__fixtures__/synthetic'
import { generateAutoZooms } from './autoZoom'
import { buildCameraTrack } from './cameraTrack'
import { buildCursorTrack } from './cursorTrack'
import { parseCursorJsonl } from './telemetry'

describe('性能', () => {
  it('1 小时 120Hz（约 43 万条）：parse + 光标轨迹 + 自动缩放 + 镜头轨迹 < 2 秒', () => {
    const duration = 3600
    // 鼠标一直在大幅摆动（不构成停留），每 20s 一对点击
    const samples: CursorSample[] = []
    for (let i = 0; i <= duration * 120; i++) {
      const t = i / 120
      samples.push({ t, x: 1280 + 800 * Math.sin(t * 3), y: 800 + 500 * Math.cos(t * 2.3), buttons: 0 })
    }
    const clicks: ClickEvent[] = []
    for (let t = 10; t < duration - 10; t += 20) {
      for (const dt of [0, 0.5]) {
        const tt = t + dt
        const x = 1280 + 800 * Math.sin(tt * 3)
        const y = 800 + 500 * Math.cos(tt * 2.3)
        clicks.push({ t: tt, type: 'down', button: 0, x, y, buttons: 1 })
        clicks.push({ t: tt + 0.08, type: 'up', button: 0, x, y, buttons: 0 })
      }
    }
    const text = toJsonl({ samples, clicks, windowFrames: [], keys: [] })

    const t0 = performance.now()
    const tel = parseCursorJsonl(text)
    const cursor = buildCursorTrack(tel.samples, { smoothing: 0.5 })
    const zooms = generateAutoZooms(tel, { frameW: 2560, frameH: 1600, duration })
    const camera = buildCameraTrack({ zooms, cursor, frameW: 2560, frameH: 1600, duration })
    const ms = performance.now() - t0

    expect(tel.samples.length).toBeGreaterThan(430000)
    expect(zooms.length).toBe(40) // 触顶 maxZooms
    expect(camera.count).toBeGreaterThan(800000)
    // 实测约 220ms（M 系列 Mac）；超过 2s 视为退化
    expect(ms).toBeLessThan(2000)
  })
})
