const pad = (n: number): string => String(n).padStart(2, '0')

/** 秒数格式化：65.4 -> "01:05"，3725 -> "1:02:05"；负数和 NaN 返回 "00:00"。 */
export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00'
  const total = Math.floor(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}
