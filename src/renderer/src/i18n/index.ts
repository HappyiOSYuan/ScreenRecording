// 渲染进程这一层：让 t() 有响应性，跟随主进程的语言设置，并设置 <html lang>。
import { ref } from 'vue'
import { getLang, onLangChange, setLang, setTracker, t, type LangState } from '@shared/i18n/core'

export { getLang, t }

const version = ref(0)
setTracker(() => void version.value)

function applyHtmlLang(): void {
  document.documentElement.lang = getLang() === 'en' ? 'en' : 'zh-CN'
}
onLangChange(() => {
  version.value++
  applyHtmlLang()
})

const apply = (s: LangState): void => setLang(s.lang)
apply(window.api.lang.initial)
window.api.lang.onState(apply)
applyHtmlLang()

/** 录制程序传来、要显示给用户的中文按原文查表；不认识的原样显示。 */
export function nativeText(raw: string): string {
  // i18n-ignore: 录制程序（native/）给的原文，用来匹配
  if (raw === '麦克风') return t('麦克风')
  return raw
}
