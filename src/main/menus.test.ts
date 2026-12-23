import { afterEach, describe, expect, it, vi } from 'vitest'
import { setLang } from '../shared/i18n/core'
import { appMenuTemplate, dockTemplate, trayTemplate, type TrayMenuActions, type TrayMenuState } from './menus'

const actions = (): TrayMenuActions => ({
  startRecording: vi.fn(),
  stopRecording: vi.fn(),
  openFolder: vi.fn(),
  openUpdate: vi.fn(),
  openSettings: vi.fn(),
  checkUpdates: vi.fn(),
  quit: vi.fn()
})
const state: TrayMenuState = { platform: 'darwin', appName: 'ScreenRecording', recording: false, busy: false, newVersion: null }
const labels = (items: { label?: string; type?: string }[]): string[] => items.map((i) => (i.type === 'separator' ? '—' : (i.label ?? '')))

afterEach(() => setLang('zh'))

describe('菜单栏菜单', () => {
  it('顺序；有新版本时多一项', () => {
    expect(labels(trayTemplate(state, actions()))).toEqual(['开始录制', '打开录制文件夹', '—', '设置…', '检查更新…', '—', '退出 ScreenRecording'])
    expect(labels(trayTemplate({ ...state, recording: true, newVersion: '9.9.9' }, actions()))).toEqual([
      '停止录制',
      '打开录制文件夹',
      '—',
      '有新版本 9.9.9…',
      '设置…',
      '检查更新…',
      '—',
      '退出 ScreenRecording'
    ])
  })
  it('英文；只有 mac 带 ⌘,；点击发出对应动作', () => {
    setLang('en')
    const a = actions()
    const items = trayTemplate({ ...state, newVersion: '9.9.9' }, a)
    expect(labels(items)).toEqual([
      'Start recording',
      'Open recordings folder',
      '—',
      'Version 9.9.9 available…',
      'Settings…',
      'Check for updates…',
      '—',
      'Quit ScreenRecording'
    ])
    for (const i of items) (i.click as (() => void) | undefined)?.()
    for (const f of [a.startRecording, a.openFolder, a.openUpdate, a.openSettings, a.checkUpdates, a.quit]) expect(f).toHaveBeenCalledOnce()
    expect(items[4].accelerator).toBe('CmdOrCtrl+,')
    expect(trayTemplate({ ...state, platform: 'win32' }, a).some((i) => i.accelerator)).toBe(false)
  })
  it('Dock 菜单', () => {
    expect(labels(dockTemplate(actions()))).toEqual(['开始录制', '打开录制文件夹', '设置…'])
  })
  it('应用菜单：三组，编辑和窗口用系统角色；不带页面自己的快捷键', () => {
    const menu = appMenuTemplate('ScreenRecording', actions())
    const sub = menu.map((m) => (m.submenu as { role?: string; type?: string; accelerator?: string }[]).filter((i) => i.type !== 'separator'))
    expect(menu.map((m) => m.label)).toEqual(['ScreenRecording', '编辑', '窗口'])
    expect(sub.map((s) => s.map((i) => i.role))).toEqual([
      ['about', undefined, undefined, 'hide', 'quit'],
      ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll'],
      ['minimize', 'close']
    ])
    expect(sub.flat().flatMap((i) => (i.accelerator ? [i.accelerator] : []))).toEqual(['CmdOrCtrl+,'])
    setLang('en')
    expect(appMenuTemplate('ScreenRecording', actions()).map((m) => m.label)).toEqual(['ScreenRecording', 'Edit', 'Window'])
  })
})
