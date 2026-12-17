import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { decideClose, editorTitle, isInsideRoot, promptFor, resolveTestChoice, type EditorReport } from './closePolicy'

const base: EditorReport = { ready: true, dirty: false, persisted: false, exporting: false }

describe('decideClose', () => {
  it('新录制且未保存/未导出：问「保存/删除」，即使没有改动', () => {
    expect(decideClose(true, base)).toBe('new')
    expect(decideClose(true, { ...base, dirty: true })).toBe('new')
  })
  it('新录制已保存过：只有再改动才问', () => {
    expect(decideClose(true, { ...base, persisted: true })).toBe('none')
    expect(decideClose(true, { ...base, persisted: true, dirty: true })).toBe('dirty')
  })
  it('打开的旧录制：永远不是新录制', () => {
    expect(decideClose(false, base)).toBe('none')
    expect(decideClose(false, { ...base, dirty: true })).toBe('dirty')
  })
  it('没加载好或正在导出：直接交给页面', () => {
    expect(decideClose(true, { ...base, ready: false })).toBe('none')
    expect(decideClose(true, { ...base, exporting: true, dirty: true })).toBe('none')
  })
})

describe('promptFor / resolveTestChoice', () => {
  it('文案与平台', () => {
    expect(promptFor('new', 'x', 'darwin').detail).toContain('废纸篓')
    expect(promptFor('new', 'x', 'win32').detail).toContain('回收站')
    const d = promptFor('dirty', '2026-01-01_10-00-00', 'darwin')
    expect(d.message).toBe('要保存对“2026-01-01_10-00-00”的更改吗？')
    expect(d.buttons).toEqual(['保存', '不保存', '取消'])
  })
  it('测试选择不在按钮里时按取消处理', () => {
    expect(resolveTestChoice('delete', promptFor('new', 'x', 'darwin'))).toBe('delete')
    expect(resolveTestChoice('discard', promptFor('new', 'x', 'darwin'))).toBe('cancel')
    expect(resolveTestChoice(undefined, promptFor('new', 'x', 'darwin'))).toBeNull()
  })
})

describe('editorTitle', () => {
  it('Windows：录制名 - 应用名，未保存加 *；mac 保持应用名', () => {
    expect(editorTitle('win32', 'ScreenRecording', '2026-01-01_10-00-00', false)).toBe('2026-01-01_10-00-00 - ScreenRecording')
    expect(editorTitle('win32', 'ScreenRecording', '2026-01-01_10-00-00', true)).toBe('*2026-01-01_10-00-00 - ScreenRecording')
    expect(editorTitle('darwin', 'ScreenRecording', 'x', true)).toBe('ScreenRecording')
  })
})

describe('isInsideRoot', () => {
  let tmp = ''
  afterEach(() => rmSync(tmp, { recursive: true, force: true }))
  it('根目录之下才允许；根本身、外部、符号链接逃逸、不存在都不行', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'sr-policy-'))
    const root = join(tmp, 'root')
    const out = join(tmp, 'outside')
    mkdirSync(join(root, 'a'), { recursive: true })
    mkdirSync(out)
    symlinkSync(out, join(root, 'link'))
    expect(await isInsideRoot(root, join(root, 'a'))).toBe(true)
    expect(await isInsideRoot(root, root)).toBe(false)
    expect(await isInsideRoot(root, out)).toBe(false)
    expect(await isInsideRoot(root, join(root, 'link'))).toBe(false)
    expect(await isInsideRoot(root, join(root, 'nope'))).toBe(false)
  })
})
