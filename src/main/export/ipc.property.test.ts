// 把 node:path 换成 win32 版本，在任何系统上都按 Windows 路径跑。
import { describe, expect, it, vi } from 'vitest'
import { IPC } from '@shared/ipc'
import { forAllAsync, type Rand } from '../../core/__fixtures__/random'
import { registerExportIpc } from './ipc'

const env = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>() }))

vi.mock('node:path', async (original) => {
  const { win32 } = await original<typeof import('node:path')>()
  return { ...win32, default: win32 }
})
vi.mock('node:fs/promises', () => ({ open: async () => ({ close: async () => undefined }), unlink: async () => undefined }))
vi.mock('electron', () => ({
  app: { isPackaged: false },
  BrowserWindow: {},
  dialog: {},
  shell: {},
  ipcMain: { handle: (c: string, fn: (...args: unknown[]) => Promise<unknown>) => void env.handlers.set(c, fn) }
}))
vi.mock('../logger', () => ({ log: { info: () => undefined, warn: () => undefined, error: () => undefined } }))

const winDir = (r: Rand): string =>
  `${r.pick(['C', 'D', 'E'])}:\\${Array.from({ length: r.int(1, 4) }, () => r.pick(['Users', 'me', 'My Videos', '录制', 'tmp-1'])).join('\\')}`

describe('属性：导出输出路径', () => {
  it('[Windows 上按冒号切分路径列表] 列表里每个目录下的文件都放行，列表外的拒绝', async () => {
    registerExportIpc(() => null)
    const open = (p: string): Promise<unknown> => env.handlers.get(IPC.exportOpen)!({ sender: { id: 1 } }, p)
    await forAllAsync(
      200,
      (r) => ({ roots: Array.from({ length: r.int(1, 4) }, (_, i) => `${winDir(r)}\\root${i}`), name: r.pick(['a.mp4', '成片 1.MP4']) }),
      async ({ roots, name }) => {
        vi.stubEnv('SCREENRECORDING_MEDIA_ROOTS', roots.join(';'))
        for (const root of roots) await expect(open(`${root}\\${name}`)).resolves.toEqual(expect.any(Number))
        // 同级的相似目录、用 .. 逃出去，都不行
        await expect(open(`${roots[0]}x\\${name}`)).rejects.toThrow()
        await expect(open(`${roots[0]}\\..\\${name}`)).rejects.toThrow()
      }
    )
    vi.unstubAllEnvs()
  })
})
