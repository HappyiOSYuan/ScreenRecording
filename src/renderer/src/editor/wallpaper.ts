// 内置壁纸的读取：合成器把背景图当作 <img> 画到 Canvas2D 再上传 WebGL。
// media:// 是跨源资源，直接用会污染画布；这里 fetch 后转成 data: URL（同源，CSP 的 img-src 允许 data:），按 id 缓存。
import { t } from '../i18n'
import { findWallpaperPreset, WALLPAPER_URL_BASE } from '@shared/backgrounds'

const cache = new Map<string, Promise<string>>()

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result))
    r.onerror = () => reject(r.error ?? new Error(t('读取壁纸失败')))
    r.readAsDataURL(blob)
  })
}

/** 壁纸 id → 可直接交给合成器的 data: URL。id 不存在时 reject。 */
export function loadWallpaperDataUrl(id: string): Promise<string> {
  const hit = cache.get(id)
  if (hit) return hit
  const preset = findWallpaperPreset(id)
  if (!preset) return Promise.reject(new Error(t('未知壁纸：{id}', { id })))
  const p = fetch(WALLPAPER_URL_BASE + preset.file)
    .then((r) => {
      if (!r.ok) throw new Error(t('读取壁纸失败：{status}', { status: r.status }))
      return r.blob()
    })
    .then(blobToDataUrl)
  p.catch(() => cache.delete(id))
  cache.set(id, p)
  return p
}
