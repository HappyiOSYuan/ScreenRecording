// 把 node:path 换成 win32 版本，在任何系统上都按 Windows 路径跑。
import { describe, expect, it, vi } from 'vitest'
import { forAllAsync, type Rand } from '../../core/__fixtures__/random'
import { MEDIA_SCHEME, registerMediaProtocol } from './protocol'

const env = vi.hoisted(() => ({ handler: null as null | ((req: Request) => Promise<Response>) }))

vi.mock('node:path', async (original) => {
  const { win32 } = await original<typeof import('node:path')>()
  return { ...win32, default: win32 }
})
vi.mock('node:fs/promises', () => ({ realpath: async (p: string) => p, stat: async () => ({ isFile: () => true, size: 0 }) }))
vi.mock('node:fs', async () => {
  const { Readable } = await import('node:stream')
  return { createReadStream: () => Readable.from([]) }
})
vi.mock('electron', () => ({
  app: { isPackaged: false, getAppPath: () => 'C:\\app' },
  protocol: { handle: (_s: string, fn: (req: Request) => Promise<Response>) => void (env.handler = fn) }
}))
vi.mock('../logger', () => ({ log: { info: () => undefined, warn: () => undefined, error: () => undefined } }))

const winDir = (r: Rand): string =>
  `${r.pick(['C', 'D', 'E'])}:\\${Array.from({ length: r.int(1, 4) }, () => r.pick(['Users', 'me', 'My Videos', '录制', 'tmp-1'])).join('\\')}`

describe('属性：media:// 放行目录', () => {
  it('[Windows 上按冒号切分路径列表] 列表里每个目录下的文件都能读，相似的同级目录读不到', async () => {
    const status = async (file: string): Promise<number> =>
      (await env.handler!(new Request(`${MEDIA_SCHEME}://local/${encodeURIComponent(file)}`))).status
    let n = 0
    await forAllAsync(
      100,
      // 放行过的目录会一直累积，所以每组用自己的目录名
      (r) => {
        n++
        return { roots: Array.from({ length: r.int(1, 4) }, (_, i) => `${winDir(r)}\\case${n}-${i}`) }
      },
      async ({ roots }) => {
        vi.stubEnv('SCREENRECORDING_MEDIA_ROOTS', roots.join(';'))
        await registerMediaProtocol()
        for (const root of roots) {
          expect(await status(`${root}\\screen.mp4`)).toBe(200)
          expect(await status(`${root}x\\screen.mp4`)).toBe(403)
        }
      }
    )
    vi.unstubAllEnvs()
  })
})
