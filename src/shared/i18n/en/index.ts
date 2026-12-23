// 英文表：按区域分文件。同一个键在两个文件里译文不同，check:i18n 会报错。
import common from './common'
import editor from './editor'
import exporting from './export'
import hud from './hud'
import main from './main'
import notify from './notify'
import permissions from './permissions'
import settings from './settings'
import update from './update'

export const en: Record<string, string> = { ...common, ...hud, ...editor, ...exporting, ...permissions, ...main, ...notify, ...update, ...settings }
