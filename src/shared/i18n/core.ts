// 翻译内核：中文原文就是键。中文环境原样返回（只填占位符），英文查 en/ 下的表，查不到时显示中文。
// 主进程、渲染进程、src/core 共用，不依赖 DOM / Electron / Vue。用法见 docs/I18N.md。
import { en } from './en'

export type Lang = 'zh' | 'en'
export type LangSetting = 'system' | 'zh' | 'en'
export type Params = Record<string, string | number>
export interface LangState {
  setting: LangSetting
  lang: Lang
}

/** system = 跟随系统：系统语言以 zh 开头用中文，其余一律英文。 */
export function resolveLang(setting: LangSetting, systemLocale: string): Lang {
  if (setting === 'zh' || setting === 'en') return setting
  return /^zh/i.test(systemLocale) ? 'zh' : 'en'
}

export function isLangSetting(v: unknown): v is LangSetting {
  return v === 'system' || v === 'zh' || v === 'en'
}

let lang: Lang = 'zh'
/** 渲染进程接上它，让界面知道译文依赖当前语言 */
let track: () => void = () => {}
const listeners = new Set<(l: Lang) => void>()

export function getLang(): Lang {
  track()
  return lang
}

export function setLang(next: Lang): void {
  if (next === lang) return
  lang = next
  for (const cb of listeners) cb(next)
}

export function onLangChange(cb: (l: Lang) => void): () => void {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

export function setTracker(fn: () => void): void {
  track = fn
}

/** `{name}` 填值；`{n|file|files}` 按 n 的值选词（1 取前一个，不输出数字）。 */
const HOLE = /\{([A-Za-z_]\w*)(?:\|([^{}|]*)\|([^{}|]*))?\}/g

export function fill(text: string, params?: Params): string {
  if (!params) return text
  return text.replace(HOLE, (whole: string, name: string, one?: string, many?: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return whole
    if (one === undefined) return String(params[name])
    return Number(params[name]) === 1 ? one : (many as string)
  })
}

/**
 * `t('版本 {version}', { version })`。同一句中文两处英文不同时用 ctx 区分：
 * `t('光标', { ctx: 'tab' })` 查 `光标##tab`，中文下仍显示 `光标`。
 */
export function t(key: string, params?: Params): string {
  track()
  const ctx = params?.ctx
  const found = lang === 'en' ? en[ctx === undefined ? key : `${key}##${ctx}`] : undefined
  return fill(found ?? key, params)
}
