import { afterEach, describe, expect, it } from 'vitest'
import { GRADIENT_PRESETS } from '../backgrounds'
import { fill, isLangSetting, onLangChange, resolveLang, setLang, t } from './core'

afterEach(() => setLang('zh'))

describe('resolveLang', () => {
  it('跟随系统：zh 开头用中文，其余英文', () => {
    expect(resolveLang('system', 'zh-Hans-CN')).toBe('zh')
    expect(resolveLang('system', 'ZH-tw')).toBe('zh')
    expect(resolveLang('system', 'en-US')).toBe('en')
    expect(resolveLang('system', 'ja-JP')).toBe('en')
  })
  it('指定了语言就不看系统', () => {
    expect(resolveLang('zh', 'en-US')).toBe('zh')
    expect(resolveLang('en', 'zh-CN')).toBe('en')
  })
  it('只认三个值', () => {
    expect(['system', 'zh', 'en', 'fr', 1].map(isLangSetting)).toEqual([true, true, true, false, false])
  })
})

describe('t', () => {
  it('中文原样返回并填占位符，英文查表', () => {
    expect(t('版本 {version}', { version: '1.2' })).toBe('版本 1.2')
    setLang('en')
    expect(t('版本 {version}', { version: '1.2' })).toBe('Version 1.2')
    expect(t('没有这句')).toBe('没有这句')
  })
  it('ctx 区分同一句中文的两种译法，中文不显示后缀', () => {
    expect(t('当前缩放', { ctx: 'tab' })).toBe('当前缩放')
    setLang('en')
    expect(t('当前缩放', { ctx: 'tab' })).toBe('Zoom')
    expect(t('当前缩放')).toBe('Current zoom')
  })
  it('单复数按数值选词；没给值的占位符原样保留', () => {
    expect(fill('{n} {n|file|files}', { n: 1 })).toBe('1 file')
    expect(fill('{n} {n|file|files}', { n: 0 })).toBe('0 files')
    expect(fill('{a} {b}', { a: 'x' })).toBe('x {b}')
  })
  it('语言变了才通知监听者，可取消', () => {
    const seen: string[] = []
    const off = onLangChange((l) => seen.push(l))
    setLang('en')
    setLang('en')
    off()
    setLang('zh')
    expect(seen).toEqual(['en'])
  })
  it('背景预设名随语言变，id 不变', () => {
    const p = GRADIENT_PRESETS[0]
    expect([p.id, p.name]).toEqual(['preset-1', '晨雾'])
    setLang('en')
    expect([p.id, p.name]).toEqual(['preset-1', 'Morning mist'])
  })
})
