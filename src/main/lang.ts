// 语言设置（主进程）：存在 userData/lang.json，告诉所有窗口和主进程各处。
import { join } from 'node:path'
import { app, BrowserWindow, ipcMain } from 'electron'
import { getLang, isLangSetting, resolveLang, setLang, type LangSetting, type LangState } from '@shared/i18n/core'
import { IPC } from '@shared/ipc'
import { loadSetting, saveSetting } from './langFirstRun'

/** 必须在任何窗口创建之前调用：preload 同步取初始值。 */
export function initLang(hadRecordings: boolean): void {
  const file = join(app.getPath('userData'), 'lang.json')
  const systemLocale = (): string => app.getPreferredSystemLanguages()[0] ?? app.getLocale()
  let setting: LangSetting = loadSetting(file, hadRecordings)
  const state = (): LangState => ({ setting, lang: getLang() })
  setLang(resolveLang(setting, systemLocale()))

  ipcMain.on(IPC.langGet, (e) => {
    e.returnValue = state()
  })
  ipcMain.handle(IPC.langSet, (_e, next: unknown): LangState => {
    if (!isLangSetting(next)) return state()
    setting = next
    saveSetting(file, setting)
    setLang(resolveLang(setting, systemLocale()))
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.webContents.send(IPC.langState, state())
    return state()
  })
}
