import { describe, expect, it } from 'vitest'
import { fixtureCursorText, fixtureMeta } from './__fixtures__/load'
import { PROJECT_VERSION, createProject, parseProject, serializeProject } from './project'
import { parseCursorJsonl } from './telemetry'

describe('project', () => {
  const tel = parseCursorJsonl(fixtureCursorText())
  const meta = fixtureMeta()

  it('createProject 默认值按 PLAN 3.2', () => {
    const p = createProject(meta, tel)
    expect(p.version).toBe(PROJECT_VERSION)
    expect(p.source).toEqual({ video: 'screen.mp4', cursor: 'cursor.jsonl', meta: 'meta.json' })
    expect(p.trim.start).toBe(0)
    expect(p.trim.end).toBeGreaterThan(7)
    expect(p.background).toEqual({ type: 'gradient', value: 'preset-3' })
    expect(p.frame).toEqual({ padding: 0.08, radius: 12, shadow: 0.5 })
    expect(p.cursor).toEqual({ size: 1.5, smoothing: 0.5, click: 'ripple', hideWhenIdle: true })
    expect(p.export).toEqual({ preset: '1080p' })
  })

  it('create → serialize → parse 往返一致', () => {
    const p = createProject(meta, tel)
    p.zooms.push({ id: 'm1', start: 1, end: 2.5, scale: 1.5, focus: { x: 0.3, y: 0.7 }, origin: 'manual' })
    const text = serializeProject(p)
    expect(text.startsWith('{\n  "version": 1,\n  "source"')).toBe(true)
    expect(parseProject(JSON.parse(text))).toEqual(p)
    expect(serializeProject(parseProject(JSON.parse(text)))).toBe(text)
  })

  it('缺字段补默认', () => {
    const p = parseProject({ version: 1, trim: { start: 1, end: 5 }, zooms: [{ start: 1, end: 2 }] })
    expect(p.source.video).toBe('screen.mp4')
    expect(p.trim).toEqual({ start: 1, end: 5 })
    expect(p.zooms[0]).toMatchObject({ id: 'z1', scale: 2, focus: 'follow', origin: 'manual' })
    expect(p.background.type).toBe('gradient')
    expect(p.cursor.click).toBe('ripple')
    expect(p.export.preset).toBe('1080p')
  })

  it('hideWhenIdle：旧工程缺字段为 false，有字段照读；序列化放在 click 之后', () => {
    expect(PROJECT_VERSION).toBe(1)
    expect(parseProject({ version: 1 }).cursor.hideWhenIdle).toBe(false)
    expect(parseProject({ version: 1, cursor: { size: 2 } }).cursor.hideWhenIdle).toBe(false)
    expect(parseProject({ version: 1, cursor: { hideWhenIdle: 'yes' } }).cursor.hideWhenIdle).toBe(false)
    for (const v of [true, false]) {
      const p = parseProject({ version: 1, cursor: { hideWhenIdle: v } })
      expect(p.cursor.hideWhenIdle).toBe(v)
      expect(Object.keys(JSON.parse(serializeProject(p)).cursor)).toEqual(['size', 'smoothing', 'click', 'hideWhenIdle'])
    }
  })

  it('高版本报错；类型错误报错', () => {
    expect(() => parseProject({ version: PROJECT_VERSION + 1 })).toThrow(/版本/)
    expect(() => parseProject(null)).toThrow()
    expect(() => parseProject({ version: 1, zooms: 'x' })).toThrow()
    expect(() => parseProject({ version: 1, zooms: [{ start: 'a', end: 2 }] })).toThrow()
  })
})
