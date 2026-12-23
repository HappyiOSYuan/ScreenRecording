// electron-builder 写的 latest-mac.yml / latest.yml：解析。
// scripts/check-release.mjs 也用它。

export interface UpdateFile {
  url: string
  sha512: string
  size: number
}

export interface UpdateYml {
  version: string
  files: UpdateFile[]
  releaseDate: string
}

const unquote = (v: string): string => {
  const s = v.trim()
  return s.length >= 2 && ((s.startsWith("'") && s.endsWith("'")) || (s.startsWith('"') && s.endsWith('"'))) ? s.slice(1, -1) : s
}

/** electron-builder 用到的那一小部分 YAML：顶层标量，以及 `files:` 下的标量表。 */
export function parseUpdateYml(text: string): UpdateYml {
  const top: Record<string, string> = {}
  const files: Record<string, string>[] = []
  let inFiles = false
  let cur: Record<string, string> | null = null
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue
    const item = /^\s*-\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(raw)
    if (inFiles && item) {
      cur = { [item[1]]: unquote(item[2]) }
      files.push(cur)
      continue
    }
    if (!/^\s/.test(raw)) {
      inFiles = false
      cur = null
      const m = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(raw)
      if (!m) continue
      if (m[1] === 'files') inFiles = true
      else top[m[1]] = unquote(m[2])
      continue
    }
    const field = /^\s+([A-Za-z0-9_]+):\s*(.*)$/.exec(raw)
    if (inFiles && field && cur) cur[field[1]] = unquote(field[2])
  }
  if (!top['version']) throw new Error('update yml has no version')
  const list: UpdateFile[] = files
    .filter((f) => f['url'] && f['sha512'])
    .map((f) => ({ url: f['url'], sha512: f['sha512'], size: Number(f['size']) || 0 }))
  if (list.length === 0 && top['path'] && top['sha512']) list.push({ url: top['path'], sha512: top['sha512'], size: 0 })
  return { version: top['version'], files: list, releaseDate: top['releaseDate'] ?? '' }
}

/** 本架构的 mac zip（文件名 `ScreenRecording-<版本>-<架构>.zip`）。 */
export function pickMacZip(y: UpdateYml, arch: string): UpdateFile | null {
  return y.files.find((f) => f.url.endsWith(`-${arch}.zip`)) ?? null
}
