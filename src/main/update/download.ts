// 把一个地址流式写进文件。不依赖 electron：fetch 由调用方给（应用里用 net.fetch，跟随系统代理）。
import { createReadStream, createWriteStream, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { t } from '../../shared/i18n/core'
import { assertAllowed, UpdateError } from './updateLogic'

export const USER_AGENT = 'ScreenRecording-Updater'
/** 这么久没有任何数据就当作网络断了 */
const STALL_MS = 60_000
const TEXT_TIMEOUT_MS = 30_000

export interface Transport {
  fetch: typeof fetch
  /** 测试用的本地更新源；null = 只访问 GitHub */
  feed: string | null
}

export async function fetchText(net: Transport, url: string): Promise<string> {
  assertAllowed(url, net.feed)
  try {
    if (url.startsWith('file:')) {
      let text = ''
      for await (const chunk of createReadStream(fileURLToPath(url), 'utf8')) text += chunk as string
      return text
    }
    const res = await net.fetch(url, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.github+json, */*' },
      signal: AbortSignal.timeout(TEXT_TIMEOUT_MS)
    })
    if (!res.ok) {
      const status = res.status
      throw new UpdateError('network', () =>
        status === 403 || status === 429 ? t('更新服务器暂时拒绝了请求，请稍后再试') : t('更新服务器返回 {status}', { status })
      )
    }
    return await res.text()
  } catch (e) {
    if (e instanceof UpdateError) throw e
    throw new UpdateError('network', () => t('无法连接更新服务器，请检查网络'))
  }
}

/** 下载到 dest 并报告字节数。返回或抛出时 dest 已关闭。取消时抛 AbortError。 */
export async function download(
  net: Transport,
  url: string,
  dest: string,
  signal: AbortSignal,
  onBytes: (bytes: number, total: number) => void
): Promise<void> {
  assertAllowed(url, net.feed)
  const stalled = new AbortController()
  let stallTimer: ReturnType<typeof setTimeout> | undefined
  const alive = (): void => {
    clearTimeout(stallTimer)
    stallTimer = setTimeout(() => stalled.abort(), STALL_MS)
  }
  const stop = AbortSignal.any([signal, stalled.signal])
  const out = createWriteStream(dest)
  const closed = new Promise<void>((resolve) => out.once('close', () => resolve()))
  // 写失败（磁盘满、目录没了）由下面检查 out.errored 报告；没有这个监听会变成未捕获异常
  out.on('error', () => undefined)

  const checkWritten = (): void => {
    const e = out.errored
    if (e) throw new UpdateError('other', () => t('写入下载文件失败：{reason}', { reason: e.message }))
  }
  const write = async (chunk: Uint8Array): Promise<void> => {
    checkWritten()
    if (out.write(chunk)) return
    // 出错的流不会 drain，只会 close
    await new Promise<void>((resolve) => {
      const done = (): void => {
        out.off('drain', done)
        out.off('close', done)
        resolve()
      }
      out.on('drain', done)
      out.on('close', done)
    })
    checkWritten()
  }

  let bytes = 0
  const consume = async (chunks: AsyncIterable<Uint8Array>, total: number): Promise<void> => {
    for await (const chunk of chunks) {
      stop.throwIfAborted()
      alive()
      await write(chunk)
      bytes += chunk.length
      onBytes(bytes, total)
    }
    stop.throwIfAborted()
  }

  try {
    alive()
    if (url.startsWith('file:')) {
      const src = fileURLToPath(url)
      await consume(createReadStream(src), statSync(src).size)
    } else {
      const res = await net.fetch(url, { headers: { 'User-Agent': USER_AGENT }, signal: stop })
      if (!res.ok || !res.body) {
        void res.body?.cancel().catch(() => undefined)
        const status = res.status
        throw new UpdateError('network', () => t('下载服务器返回 {status}', { status }))
      }
      // 重定向后的地址也必须在允许范围内（本地更新源不重定向）
      if (res.url) assertAllowed(res.url, net.feed)
      await consume(res.body as unknown as AsyncIterable<Uint8Array>, Number(res.headers.get('content-length')) || 0)
    }
    checkWritten()
    out.end()
    await closed
    checkWritten()
  } catch (e) {
    out.destroy()
    await closed
    if (signal.aborted) throw new DOMException('aborted', 'AbortError')
    if (e instanceof UpdateError) throw e
    throw new UpdateError('network', () => t('下载中断，网络可能断开了'))
  } finally {
    clearTimeout(stallTimer)
  }
}
