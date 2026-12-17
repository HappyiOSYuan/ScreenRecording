// 导出输出文件的写入：渲染进程里的编码器按 position 把字节写进来（MP4 封装会回头改文件头）。
import { open, unlink, type FileHandle } from 'node:fs/promises'
import { delimiter, isAbsolute, join, resolve, sep } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { IPC } from '@shared/ipc'
import { log } from '../logger'

interface OutputFile {
  path: string
  handle: FileHandle
}

const files = new Map<number, OutputFile>()
let nextId = 1
/** 最近一次 export:chooseOutput 返回的路径：export:open 只接受它（用户在保存对话框里选的位置） */
let approvedPath: string | null = null

/**
 * 开发版测试用（未打包才生效）：
 * - SCREENRECORDING_EXPORT_DIR：跳过保存对话框，输出到该目录下的 <默认文件名>
 * - SCREENRECORDING_MEDIA_ROOTS 里的目录：export:open 也接受其中的路径（导出测试页直接写测试目录）
 * - SCREENRECORDING_EXPORT_FAIL=enospc：export:write 抛 ENOSPC（每次写入时读取，测试里可随时开关）
 */
const devOnly = (name: string): string | undefined => (app.isPackaged ? undefined : process.env[name])

function devAllowedRoots(): string[] {
  const extra = devOnly('SCREENRECORDING_MEDIA_ROOTS')
  return extra ? extra.split(delimiter).filter(Boolean).map((d) => resolve(d)) : []
}

function isApproved(path: string): boolean {
  if (approvedPath !== null && path === approvedPath) return true
  const p = resolve(path)
  return devAllowedRoots().some((root) => p.startsWith(root + sep))
}

function take(id: number): OutputFile {
  const f = files.get(id)
  if (!f) throw new Error(`export: 未知的输出 id ${id}`)
  return f
}

export function registerExportIpc(): void {
  ipcMain.handle(IPC.exportChooseOutput, async (e, defaultName: string): Promise<string | null> => {
    const dir = devOnly('SCREENRECORDING_EXPORT_DIR')
    if (dir) {
      approvedPath = join(dir, defaultName.replace(/[\\/]/g, '_'))
      return approvedPath
    }
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = { defaultPath: defaultName, filters: [{ name: 'MP4', extensions: ['mp4'] }] }
    const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
    if (r.canceled || !r.filePath) return null
    approvedPath = r.filePath
    return approvedPath
  })

  ipcMain.handle(IPC.exportOpen, async (_e, path: string): Promise<number> => {
    if (typeof path !== 'string' || !isAbsolute(path) || !path.toLowerCase().endsWith('.mp4')) {
      throw new Error('export: 输出路径必须是 .mp4 绝对路径')
    }
    if (!isApproved(path)) throw new Error('export: 输出路径不是用户选定的位置')
    const handle = await open(path, 'w')
    const id = nextId++
    files.set(id, { path, handle })
    return id
  })

  ipcMain.handle(IPC.exportWrite, async (_e, id: number, position: number, bytes: Uint8Array): Promise<void> => {
    const f = take(id)
    if (devOnly('SCREENRECORDING_EXPORT_FAIL') === 'enospc') {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    }
    await f.handle.write(bytes, 0, bytes.byteLength, position)
  })

  ipcMain.handle(IPC.exportClose, async (_e, id: number): Promise<void> => {
    const f = take(id)
    files.delete(id)
    await f.handle.close()
  })

  ipcMain.handle(IPC.exportAbort, async (_e, id: number): Promise<void> => {
    const f = files.get(id)
    if (!f) return
    files.delete(id)
    await f.handle.close().catch(() => undefined)
    await unlink(f.path).catch((err: unknown) => log.warn(`export: 删除半成品失败 ${String(err)}`))
  })

  ipcMain.handle(IPC.exportReveal, (_e, path: string): void => {
    shell.showItemInFolder(path)
  })
}
