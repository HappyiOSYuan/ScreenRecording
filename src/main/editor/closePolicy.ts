// 关闭编辑器窗口时的决策与文案（纯函数，便于单测）。
import { t } from '../../shared/i18n/core'
import { realpath } from 'node:fs/promises'
import { sep } from 'node:path'

/** 渲染进程报告的编辑器状态 */
export interface EditorReport {
  /** 工程已加载，可以保存（加载失败或还在加载时为 false：直接关闭，不询问） */
  ready: boolean
  /** 有未保存的改动 */
  dirty: boolean
  /** 本次已保存过，或已成功导出过 */
  persisted: boolean
  /** 正在导出：交给页面自己的 beforeunload 拦截 */
  exporting: boolean
}

export type CloseKind = 'new' | 'dirty' | 'none'

/**
 * 关闭窗口时要问什么。
 * openedAsNew：由「录制结束自动打开」打开、且当时没有 project.json。
 */
export function decideClose(openedAsNew: boolean, r: EditorReport): CloseKind {
  if (!r.ready || r.exporting) return 'none'
  if (openedAsNew && !r.persisted) return 'new'
  if (r.dirty) return 'dirty'
  return 'none'
}

export type CloseChoice = 'save' | 'discard' | 'delete' | 'cancel'

export interface PromptText {
  message: string
  detail: string
  /** 按钮顺序；与 choices 一一对应 */
  buttons: string[]
  choices: CloseChoice[]
}

export function promptFor(kind: 'new' | 'dirty', name: string, platform: string): PromptText {
  if (kind === 'new') {
    return {
      message: t('要保存这段录制吗？'),
      detail: platform === 'win32' ? t('如果不保存，录制文件将移到回收站。') : t('如果不保存，录制文件将移到废纸篓。'),
      buttons: [t('保存'), t('删除录制'), t('取消')],
      choices: ['save', 'delete', 'cancel']
    }
  }
  return {
    message: t('要保存对“{name}”的更改吗？', { name }),
    detail: t('如果不保存，你的更改将丢失。'),
    buttons: [t('保存'), t('不保存'), t('取消')],
    choices: ['save', 'discard', 'cancel']
  }
}

/**
 * 编辑器窗口标题。mac 保持应用名（未保存状态由 setDocumentEdited 的圆点表示）；
 * Windows 按记事本习惯：`<录制名> - ScreenRecording`，有未保存改动时前面加 `*`。
 */
export function editorTitle(platform: string, appName: string, recordingName: string, dirty: boolean): string {
  if (platform !== 'win32') return appName
  return `${dirty ? '*' : ''}${recordingName} - ${appName}`
}

/** 测试钩子给出的选择必须是该对话框里存在的按钮，否则当作取消（最保守）。 */
export function resolveTestChoice(raw: string | undefined, prompt: PromptText): CloseChoice | null {
  if (!raw) return null
  const c = raw as CloseChoice
  return prompt.choices.includes(c) ? c : 'cancel'
}

/** target 真实路径在 root 真实路径之下（不含 root 本身）才允许删除。 */
export async function isInsideRoot(root: string, target: string): Promise<boolean> {
  try {
    const [r, t] = await Promise.all([realpath(root), realpath(target)])
    const base = r.endsWith(sep) ? r : r + sep
    return t !== r && t.startsWith(base)
  } catch {
    return false
  }
}
