// 编辑器窗口的关闭拦截：改动状态由渲染进程上报；关闭时按 closePolicy 询问保存 / 删除。
import { t } from '@shared/i18n/core'
import { existsSync } from 'node:fs'
import { basename, join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { APP_NAME } from '@shared/app'
import { IPC, type EditorReportPayload } from '@shared/ipc'
import { log } from '../logger'
import { decideClose, editorTitle, isInsideRoot, promptFor, resolveTestChoice, type CloseChoice, type EditorReport } from './closePolicy'

const SAVE_TIMEOUT_MS = 5000
const CLOSE_WAIT_MS = 3000

/** 未打包才生效的测试钩子：SCREENRECORDING_TEST_CLOSE_CHOICE=save|discard|delete|cancel 直接给出对话框的选择 */
const devOnly = (name: string): string | undefined => (app.isPackaged ? undefined : process.env[name])

interface Entry {
  dir: string
  /** 由录制结束自动打开，且打开时没有 project.json */
  openedAsNew: boolean
  report: EditorReport
  allowClose: boolean
}

export class EditorCloseGuard {
  private readonly entries = new Map<BrowserWindow, Entry>()
  private readonly pendingSaves = new Map<number, (r: { ok: boolean; message?: string }) => void>()
  private nextReq = 1
  private asking = false
  private quitting = false
  /** 用户选择留下（或导出中拦下关闭）时调用：这次退出作废 */
  onStay: () => void = () => undefined

  constructor(private readonly recordingsRoot: string) {
    ipcMain.on(IPC.editorReport, (e: IpcMainEvent, r: EditorReportPayload) => this.onReport(e, r))
    ipcMain.handle(IPC.editorSaveResult, (_e: IpcMainInvokeEvent, id: number, ok: boolean, message?: string): void => {
      this.pendingSaves.get(id)?.({ ok, message })
    })
    ipcMain.handle(IPC.editorSaveFailed, (e: IpcMainInvokeEvent, message: string): Promise<void> => {
      const win = BrowserWindow.fromWebContents(e.sender)
      return this.showError(win, String(message))
    })
  }

  /** App 开始退出（before-quit）：逐个关闭编辑器，每个处理完后继续退出。 */
  setQuitting(on: boolean): void {
    this.quitting = on
  }

  /** 正在退出，且还有编辑器要询问是否保存（用户可能取消这次退出） */
  quitNeedsPrompt(): boolean {
    return this.quitting && [...this.entries.values()].some((e) => !e.allowClose && decideClose(e.openedAsNew, e.report) !== 'none')
  }

  isExporting(): boolean {
    return [...this.entries.values()].some((e) => e.report.exporting)
  }

  private stay(): void {
    this.quitting = false
    this.onStay()
  }

  attach(win: BrowserWindow, dir: string, openedAsFreshRecording: boolean): void {
    const entry: Entry = {
      dir,
      openedAsNew: openedAsFreshRecording && !existsSync(join(dir, 'project.json')),
      report: { ready: false, dirty: false, persisted: false, exporting: false },
      allowClose: false
    }
    this.entries.set(win, entry)
    this.updateTitle(win, entry)
    win.on('close', (e) => {
      if (entry.allowClose) return
      const kind = decideClose(entry.openedAsNew, entry.report)
      if (kind === 'none') {
        // 导出中：不弹框，交给页面的 beforeunload 拦截；这次不会真的退出
        if (entry.report.exporting) this.stay()
        return
      }
      e.preventDefault()
      if (this.asking) return
      void this.ask(win, entry, kind)
    })
    win.on('closed', () => {
      this.entries.delete(win)
    })
  }

  private onReport(e: IpcMainEvent, r: EditorReportPayload): void {
    const win = BrowserWindow.fromWebContents(e.sender)
    const entry = win ? this.entries.get(win) : undefined
    if (!win || !entry) return
    entry.report = { ready: !!r.ready, dirty: !!r.dirty, persisted: !!r.persisted, exporting: !!r.exporting }
    if (process.platform === 'darwin' && !win.isDestroyed()) win.setDocumentEdited(entry.report.dirty)
    this.updateTitle(win, entry)
  }

  /** Windows：标题带录制名与未保存标记（mac 保持原样，不改标题）。 */
  private updateTitle(win: BrowserWindow, entry: Entry): void {
    if (process.platform !== 'win32' || win.isDestroyed()) return
    win.setTitle(editorTitle(process.platform, APP_NAME, basename(entry.dir), entry.report.dirty))
  }

  private async ask(win: BrowserWindow, entry: Entry, kind: 'new' | 'dirty'): Promise<void> {
    this.asking = true
    try {
      const prompt = promptFor(kind, basename(entry.dir), process.platform)
      let choice: CloseChoice | null = resolveTestChoice(devOnly('SCREENRECORDING_TEST_CLOSE_CHOICE'), prompt)
      // 测试钩子也像真对话框一样异步给结果：退出时其他窗口能看到「还在询问」
      if (choice !== null) await new Promise((resolve) => setImmediate(resolve))
      else {
        if (win.isMinimized()) win.restore()
        win.show()
        const r = await dialog.showMessageBox(win, {
          type: 'warning',
          // Windows：按钮显示为普通按钮（不是命令链接），标题栏写应用名；mac 的 sheet 不需要
          ...(process.platform === 'win32' ? { noLink: true, title: APP_NAME } : {}),
          message: prompt.message,
          detail: prompt.detail,
          buttons: prompt.buttons,
          defaultId: 0,
          cancelId: prompt.choices.indexOf('cancel')
        })
        choice = prompt.choices[r.response] ?? 'cancel'
      }
      if (choice === 'cancel') {
        this.stay()
        return
      }
      if (choice === 'save') {
        const res = await this.requestSave(win)
        if (!res.ok) {
          this.stay()
          log.warn(`关闭前保存失败：${res.message ?? ''}`)
          await this.showError(win, res.message ?? t('保存失败'))
          return
        }
        await this.closeWindow(win, entry)
      } else if (choice === 'discard') {
        await this.closeWindow(win, entry)
      } else if (choice === 'delete') {
        const closed = await this.closeWindow(win, entry)
        if (closed) await this.trash(entry.dir)
      }
    } finally {
      this.asking = false
      if (this.quitting) app.quit() // 还在退出流程中：不要求用户再按一次 ⌘Q
    }
  }

  /** 关闭窗口并等它真正关掉；返回是否已关闭。 */
  private async closeWindow(win: BrowserWindow, entry: Entry): Promise<boolean> {
    if (win.isDestroyed()) return true
    entry.allowClose = true
    const closed = new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), CLOSE_WAIT_MS)
      win.once('closed', () => {
        clearTimeout(t)
        resolve(true)
      })
    })
    win.close()
    const ok = await closed
    if (!ok) entry.allowClose = false
    return ok
  }

  private async trash(dir: string): Promise<void> {
    if (!(await isInsideRoot(this.recordingsRoot, dir))) {
      log.warn(`拒绝删除录制目录（不在录制根目录之下）：${dir}`)
      return
    }
    try {
      await shell.trashItem(dir)
      log.info(`录制已移到${process.platform === 'win32' ? '回收站' : '废纸篓'}：${dir}`)
    } catch (err) {
      log.error(`移到废纸篓失败：${String(err)}`)
    }
  }

  private requestSave(win: BrowserWindow): Promise<{ ok: boolean; message?: string }> {
    const id = this.nextReq++
    return new Promise((resolve) => {
      const done = (r: { ok: boolean; message?: string }): void => {
        clearTimeout(timer)
        this.pendingSaves.delete(id)
        resolve(r)
      }
      const timer = setTimeout(() => done({ ok: false, message: t('保存超时') }), SAVE_TIMEOUT_MS)
      this.pendingSaves.set(id, done)
      if (win.isDestroyed()) done({ ok: false, message: t('窗口已关闭') })
      else win.webContents.send(IPC.editorSaveRequest, id)
    })
  }

  private async showError(win: BrowserWindow | null, message: string): Promise<void> {
    if (devOnly('SCREENRECORDING_TEST_CLOSE_CHOICE')) return // 测试时不弹框
    const opts = { type: 'error' as const, message: t('无法保存'), detail: message, buttons: [t('好')] }
    if (win && !win.isDestroyed()) await dialog.showMessageBox(win, opts)
    else await dialog.showMessageBox(opts)
  }
}
