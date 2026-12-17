// 平台差异（只在这里判断；渲染进程通过 preload 拿平台，不直接访问 process）。
export const isMac: boolean = window.api.platform === 'darwin'

/** 「命令键」按下且没有按其他修饰键：mac 是 ⌘，Windows/Linux 是 Ctrl。 */
export function isCommandOnly(e: KeyboardEvent): boolean {
  return isMac ? e.metaKey && !e.ctrlKey && !e.altKey : e.ctrlKey && !e.metaKey && !e.altKey
}

/** 全局快捷键「显示/隐藏控制条」的界面写法：mac ⌘⇧2，Windows Ctrl+Shift+2。 */
export const hudShortcutLabel: string = isMac ? '⌘⇧2' : 'Ctrl+Shift+2'
