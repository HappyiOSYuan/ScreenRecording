// updateZoom / setZoomRange 的性质测试（node 环境）：固定种子，失败信息带种子和输入。
import { createPinia, setActivePinia } from 'pinia'
import { describe, expect, it, vi } from 'vitest'
import type { Project, RecordingMeta, Telemetry, ZoomRegion } from '@core/types'
import { MIN_ZOOM_SECONDS, useEditorStore } from './editor'

// 真实模块在导入时访问 window / document
vi.mock('../i18n', () => ({ t: (s: string) => s }))

const RUNS = 8000
const EPS = 1e-9

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), a | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

interface Case {
  duration: number
  zooms: ZoomRegion[]
  index: number
  start: number
  end: number
  scale: number
}

const zoom = (id: string, start: number, end: number): ZoomRegion => ({
  id,
  start,
  end,
  scale: 2,
  focus: 'follow',
  origin: 'auto'
})

/** 不重叠的 1~3 个片段，空隙和片段常常窄于最短时长，时间都是非整毫秒 */
function gen(r: () => number): Case {
  const span = (): number => (r() < 0.3 ? 0 : r() * (r() < 0.5 ? 0.6 : 4))
  const zooms: ZoomRegion[] = []
  let t = 0
  const n = 1 + Math.floor(r() * 3)
  for (let i = 0; i < n; i++) {
    const start = t + span()
    t = start + 0.05 + span()
    zooms.push(zoom(`z${i}`, start, t))
  }
  return {
    duration: t + span(),
    zooms,
    index: Math.floor(r() * n),
    start: r() * 20 - 5,
    end: r() * 20 - 5,
    scale: 1.2 + Math.floor(r() * 18) / 10
  }
}

function setup(c: Pick<Case, 'duration' | 'zooms'>): ReturnType<typeof useEditorStore> {
  setActivePinia(createPinia())
  const store = useEditorStore()
  store.meta = { durationSec: c.duration, sizePixels: { w: 100, h: 100 } } as RecordingMeta
  store.telemetry = { samples: [] } as unknown as Telemetry
  store.project = { trim: { start: 0, end: c.duration }, zooms: c.zooms.map((z) => ({ ...z })) } as Project
  return store
}

type Edit = (store: ReturnType<typeof useEditorStore>, id: string, c: Case) => void

function property(edit: Edit, patchesScale: boolean): void {
  for (let seed = 1; seed <= RUNS; seed++) {
    const c = gen(rng(seed))
    const store = setup(c)
    const before = c.zooms[c.index]
    edit(store, before.id, c)
    const zooms = store.project!.zooms
    const out = zooms[c.index]
    const lo = c.index > 0 ? c.zooms[c.index - 1].end : 0
    const hi = c.index < c.zooms.length - 1 ? c.zooms[c.index + 1].start : c.duration
    const msg = `seed=${seed} 输入=${JSON.stringify(c)} 输出=${JSON.stringify(out)}`
    if (hi - lo < MIN_ZOOM_SECONDS - EPS) {
      expect([out.start, out.end], msg).toEqual([before.start, before.end])
    } else if (out.start < lo - EPS || out.end > hi + EPS || out.end - out.start < MIN_ZOOM_SECONDS - EPS) {
      expect.fail(`越界或过短 ${msg}`)
    }
    if (patchesScale && Math.abs(out.scale - c.scale) > EPS) expect.fail(`倍数没改 ${msg}`)
    for (let i = 0; i < zooms.length; i++) {
      if (i !== c.index) expect(zooms[i], msg).toEqual(c.zooms[i])
    }
  }
}

describe('性质：改缩放片段的时间范围', () => {
  it('updateZoom 同时改起止和倍数', () => {
    property((s, id, c) => s.updateZoom(id, { start: c.start, end: c.end, scale: c.scale }), true)
  })
  it('updateZoom 只改起点', () => {
    property((s, id, c) => s.updateZoom(id, { start: c.start }), false)
  })
  it('updateZoom 只改终点', () => {
    property((s, id, c) => s.updateZoom(id, { end: c.end }), false)
  })
  it('setZoomRange', () => {
    property((s, id, c) => s.setZoomRange(id, c.start, c.end), false)
  })
})

describe('放不下最短时长的空隙', () => {
  it('录制短于 1 秒：起止保持原样，仍可改倍数和焦点', () => {
    const store = setup({ duration: 0.6, zooms: [zoom('a', 0.1, 0.5)] })
    store.updateZoom('a', { start: 0, end: 0.6, scale: 2.5, focus: { x: 0.2, y: 0.3 } })
    expect(store.project!.zooms[0]).toEqual({
      id: 'a',
      start: 0.1,
      end: 0.5,
      scale: 2.5,
      focus: { x: 0.2, y: 0.3 },
      origin: 'manual'
    })
  })
  it('相邻片段之间不足 1 秒：不压进前一段', () => {
    const store = setup({ duration: 10, zooms: [zoom('a', 0, 3), zoom('b', 3.2, 3.6), zoom('c', 3.8, 6)] })
    store.updateZoom('b', { start: 3.1 })
    expect([store.project!.zooms[1].start, store.project!.zooms[1].end]).toEqual([3.2, 3.6])
  })
})
