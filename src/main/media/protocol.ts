// media:// 协议：让渲染进程读取录制文件（预览 <video> 与导出共用）。
// URL 形如 media://local/<encodeURIComponent(绝对路径)>；支持 Range；只放行「允许目录」下的文件。
import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, extname, join, sep } from 'node:path'
import { Readable } from 'node:stream'
import { app, protocol } from 'electron'
import { log } from '../logger'

export const MEDIA_SCHEME = 'media'

const MIME: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.json': 'application/json',
  '.jsonl': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg'
}

/** media://wallpapers/<文件名> 映射到内置壁纸目录（resources/wallpapers），不暴露绝对路径 */
const WALLPAPER_HOST = 'wallpapers'

function wallpaperDir(): string {
  return app.isPackaged ? join(process.resourcesPath, 'wallpapers') : join(app.getAppPath(), 'resources', 'wallpapers')
}

const roots = new Set<string>()
let defaultRootReal: string | null = null

async function toReal(dir: string): Promise<string | null> {
  try {
    return await realpath(dir)
  } catch {
    return null
  }
}

/** 允许渲染进程通过 media:// 读取该目录（T5/T6 打开录制时调用）。 */
export async function allowMediaRoot(dir: string): Promise<void> {
  const real = await toReal(dir)
  if (real) roots.add(real)
  else log.warn(`allowMediaRoot: 目录不存在 ${dir}`)
}

async function isAllowed(realFile: string): Promise<boolean> {
  if (!defaultRootReal) defaultRootReal = await toReal(join(homedir(), 'Movies', 'ScreenRecording'))
  const all = defaultRootReal ? [defaultRootReal, ...roots] : [...roots]
  return all.some((r) => realFile === r || realFile.startsWith(r.endsWith(sep) ? r : r + sep))
}

/** 必须在 app ready 之前调用。 */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true }
    }
  ])
}

function deny(status: number, text: string): Response {
  return new Response(text, { status })
}

function parseRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m) return null
  let start: number
  let end: number
  if (m[1] === '' && m[2] === '') return null
  if (m[1] === '') {
    // 后缀范围：最后 N 字节
    const n = Number(m[2])
    start = Math.max(0, size - n)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1)
  }
  if (!(start <= end) || start >= size) return null
  return { start, end }
}

async function handle(request: Request): Promise<Response> {
  let filePath: string
  try {
    const url = new URL(request.url)
    const name = decodeURIComponent(url.pathname.slice(1))
    filePath = url.hostname === WALLPAPER_HOST ? join(wallpaperDir(), basename(name)) : name
  } catch {
    return deny(400, 'bad url')
  }
  const real = await toReal(filePath)
  if (!real) return deny(404, 'not found')
  if (!(await isAllowed(real))) {
    log.warn(`media: 拒绝读取 ${filePath}`)
    return deny(403, 'forbidden')
  }
  const st = await stat(real)
  if (!st.isFile()) return deny(404, 'not found')
  const size = st.size
  const headers: Record<string, string> = {
    'Content-Type': MIME[extname(real).toLowerCase()] ?? 'application/octet-stream',
    'Accept-Ranges': 'bytes',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges'
  }
  const rangeHeader = request.headers.get('range')
  if (rangeHeader) {
    const r = parseRange(rangeHeader, size)
    if (!r) return new Response(null, { status: 416, headers: { ...headers, 'Content-Range': `bytes */${size}` } })
    const body = Readable.toWeb(createReadStream(real, { start: r.start, end: r.end })) as ReadableStream
    return new Response(body, {
      status: 206,
      headers: {
        ...headers,
        'Content-Range': `bytes ${r.start}-${r.end}/${size}`,
        'Content-Length': String(r.end - r.start + 1)
      }
    })
  }
  const body = Readable.toWeb(createReadStream(real)) as ReadableStream
  return new Response(body, { status: 200, headers: { ...headers, 'Content-Length': String(size) } })
}

/** app ready 之后调用：挂上 media:// 处理器。额外目录可用环境变量 SCREENRECORDING_MEDIA_ROOTS（按系统路径分隔符分隔：mac 冒号、Windows 分号，测试用；只在未打包时生效）。 */
export async function registerMediaProtocol(): Promise<void> {
  protocol.handle(MEDIA_SCHEME, (req) =>
    handle(req).catch((err: unknown) => {
      log.error(`media: ${String(err)}`)
      return deny(500, 'error')
    })
  )
  await allowMediaRoot(wallpaperDir())
  const extra = process.env['SCREENRECORDING_MEDIA_ROOTS']
  if (extra && !app.isPackaged) for (const d of extra.split(delimiter).filter(Boolean)) await allowMediaRoot(d)
}
