import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { firstRunSetting, loadSetting } from './langFirstRun'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sr-lang-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

const file = (): string => join(dir, 'sub', 'lang.json')
const saved = (): unknown => JSON.parse(readFileSync(file(), 'utf8'))

describe('首次运行的语言', () => {
  it('旧版升级保持中文，全新安装跟随系统', () => {
    expect(firstRunSetting(true)).toBe('zh')
    expect(firstRunSetting(false)).toBe('system')
  })
  it('没有 lang.json：决定后立即写下，之后即使有了录制目录也不变', () => {
    expect(loadSetting(file(), false)).toBe('system')
    expect(saved()).toEqual({ language: 'system' })
    expect(loadSetting(file(), true)).toBe('system')
  })
  it('升级写入 zh', () => {
    expect(loadSetting(file(), true)).toBe('zh')
    expect(saved()).toEqual({ language: 'zh' })
  })
  it('已保存的选择优先；内容损坏时重新决定', () => {
    loadSetting(file(), false)
    writeFileSync(file(), JSON.stringify({ language: 'en' }))
    expect(loadSetting(file(), true)).toBe('en')
    writeFileSync(file(), '{')
    expect(loadSetting(file(), true)).toBe('zh')
  })
})
