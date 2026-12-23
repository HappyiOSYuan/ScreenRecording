// 读 lang.json；没有时决定初始值并立即写下（否则全新安装下次启动会被当成升级）。纯 Node，便于单测。
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { isLangSetting, type LangSetting } from '../shared/i18n/core'

/** 旧版只有中文：录制目录已经存在说明是升级，保持中文；全新安装跟随系统。 */
export const firstRunSetting = (hadRecordings: boolean): LangSetting => (hadRecordings ? 'zh' : 'system')

export function saveSetting(file: string, setting: LangSetting): void {
  try {
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, JSON.stringify({ language: setting }))
  } catch {
    // 写不进去：本次照常使用，下次启动重新决定
  }
}

export function loadSetting(file: string, hadRecordings: boolean): LangSetting {
  try {
    const saved = (JSON.parse(readFileSync(file, 'utf8')) as { language?: unknown }).language
    if (isLangSetting(saved)) return saved
  } catch {
    // 没有 lang.json 或内容损坏
  }
  const setting = firstRunSetting(hadRecordings)
  saveSetting(file, setting)
  return setting
}
