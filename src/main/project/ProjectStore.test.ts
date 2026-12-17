import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createProject } from '@core/project'
import { parseCursorJsonl } from '@core/telemetry'
import { ProjectStore } from './ProjectStore'

const FIXTURE = fileURLToPath(new URL('../../../tests/fixtures/rec-synthetic', import.meta.url))

let base: string
let root: string
let rec: string
let store: ProjectStore

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'sr-store-'))
  root = join(base, 'root')
  rec = join(root, '2026-01-01_00-00-00')
  mkdirSync(root)
  cpSync(FIXTURE, rec, { recursive: true })
  store = new ProjectStore(root)
})

afterEach(() => rmSync(base, { recursive: true, force: true }))

describe('ProjectStore', () => {
  it('load：没有 project.json 时 project 为 null', async () => {
    const r = await store.load(rec)
    expect(r.project).toBeNull()
    expect(r.meta.sizePixels.w).toBe(2560)
    expect(r.cursorText.length).toBeGreaterThan(0)
    expect(r.videoPath.endsWith('screen.mp4')).toBe(true)
  })

  it('save 后 load 能读回，且不留 .tmp 文件', async () => {
    const loaded = await store.load(rec)
    const project = createProject(loaded.meta, parseCursorJsonl(loaded.cursorText))
    await store.save(rec, project)
    expect(existsSync(join(rec, 'project.json'))).toBe(true)
    expect(existsSync(join(rec, 'project.json.tmp'))).toBe(false)
    const again = await store.load(rec)
    expect(again.project?.trim.end).toBe(project.trim.end)
    expect(again.project?.zooms.length).toBe(project.zooms.length)
  })

  it('save 拒绝无效内容，且不覆盖已有文件', async () => {
    const loaded = await store.load(rec)
    await store.save(rec, createProject(loaded.meta, parseCursorJsonl(loaded.cursorText)))
    const before = readFileSync(join(rec, 'project.json'), 'utf8')
    await expect(store.save(rec, { version: 99 })).rejects.toThrow()
    await expect(store.save(rec, 'x')).rejects.toThrow()
    expect(readFileSync(join(rec, 'project.json'), 'utf8')).toBe(before)
  })

  it('project.json 损坏时 load 抛错', async () => {
    writeFileSync(join(rec, 'project.json'), '{not json')
    await expect(store.load(rec)).rejects.toThrow()
  })

  it('拒绝录制根目录之外的目录，allow 之后放行', async () => {
    const other = join(base, 'other')
    cpSync(FIXTURE, other, { recursive: true })
    await expect(store.load(other)).rejects.toThrow(/不允许/)
    await expect(store.save(other, {})).rejects.toThrow(/不允许/)
    await store.allow(other)
    await expect(store.load(other)).resolves.toBeTruthy()
  })

  it('拒绝 .. 和符号链接逃逸', async () => {
    const other = join(base, 'other')
    cpSync(FIXTURE, other, { recursive: true })
    await expect(store.load(join(rec, '..', '..', 'other'))).rejects.toThrow(/不允许/)
    symlinkSync(other, join(root, 'link'))
    await expect(store.load(join(root, 'link'))).rejects.toThrow(/不允许/)
  })

  it('目录不存在时抛错', async () => {
    await expect(store.load(join(root, 'nope'))).rejects.toThrow(/不存在/)
    await expect(store.allow(join(base, 'nope'))).rejects.toThrow(/不存在/)
  })
})
