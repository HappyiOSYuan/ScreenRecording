import { describe, expect, it } from 'vitest'
import {
  cameraViewport,
  computeLayout,
  outputToSource,
  sourceToOutput
} from './layout'

describe('computeLayout', () => {
  it('padding 0 且比例相同时铺满', () => {
    const { content } = computeLayout({ outW: 1920, outH: 1080, frameW: 2560, frameH: 1440, padding: 0 })
    expect(content).toEqual({ x: 0, y: 0, w: 1920, h: 1080 })
  })
  it('按短边比例留白并居中', () => {
    const { content } = computeLayout({ outW: 1920, outH: 1080, frameW: 2560, frameH: 1600, padding: 0.1 })
    // 可用区 1704x864；源 1.6 比例 -> 高度受限
    expect(content.h).toBeCloseTo(864, 6)
    expect(content.w).toBeCloseTo(1382.4, 6)
    expect(content.x).toBeCloseTo((1920 - 1382.4) / 2, 6)
    expect(content.y).toBeCloseTo(108, 6)
  })
})

describe('cameraViewport / 坐标映射', () => {
  const frameW = 2560
  const frameH = 1600
  const content = { x: 100, y: 50, w: 1280, h: 800 }

  it('无缩放：四角映射到内容区四角', () => {
    const vp = cameraViewport({ scale: 1, cx: frameW / 2, cy: frameH / 2 }, frameW, frameH)
    expect(vp).toEqual({ x: 0, y: 0, w: frameW, h: frameH })
    expect(sourceToOutput({ x: 0, y: 0 }, vp, content)).toEqual({ x: 100, y: 50 })
    expect(sourceToOutput({ x: frameW, y: frameH }, vp, content)).toEqual({ x: 1380, y: 850 })
    expect(sourceToOutput({ x: frameW, y: 0 }, vp, content)).toEqual({ x: 1380, y: 50 })
    expect(sourceToOutput({ x: 0, y: frameH }, vp, content)).toEqual({ x: 100, y: 850 })
  })

  it('2x 缩放：中心点和角点映射正确', () => {
    const vp = cameraViewport({ scale: 2, cx: 1920, cy: 1200 }, frameW, frameH)
    expect(vp).toEqual({ x: 1280, y: 800, w: 1280, h: 800 })
    expect(sourceToOutput({ x: 1920, y: 1200 }, vp, content)).toEqual({ x: 740, y: 450 })
    expect(sourceToOutput({ x: 1280, y: 800 }, vp, content)).toEqual({ x: 100, y: 50 })
    expect(sourceToOutput({ x: 2560, y: 1600 }, vp, content)).toEqual({ x: 1380, y: 850 })
  })

  it('往返误差 < 1e-6', () => {
    const vp = cameraViewport({ scale: 1.7, cx: 1500.123, cy: 900.456 }, frameW, frameH)
    for (const p of [{ x: 0, y: 0 }, { x: 1234.5678, y: 987.654 }, { x: 2560, y: 1600 }]) {
      const back = outputToSource(sourceToOutput(p, vp, content), vp, content)
      expect(Math.abs(back.x - p.x)).toBeLessThan(1e-6)
      expect(Math.abs(back.y - p.y)).toBeLessThan(1e-6)
    }
  })
})
