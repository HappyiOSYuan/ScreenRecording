import { typingSegments } from './telemetry'
import type { Telemetry, ZoomRegion } from './types'

/** 自动缩放参数（PLAN-M1 第 4 节）。所有阈值集中在这里。 */
export interface AutoZoomConfig {
  /** 停留：最短持续（秒） */
  dwellMin: number
  /** 停留：单个候选最长持续（秒），更久的静止视为发呆/阅读，不算停留 */
  dwellMax: number
  /** 停留：移动阈值，占画面短边的比例 */
  dwellMoveRatio: number
  /** 聚类：候选间最大时间间隔（秒） */
  clusterGap: number
  /** 聚类：候选间最大距离，占画面短边的比例 */
  clusterDistRatio: number
  /** 片段：首个候选之前提前多久（秒） */
  leadIn: number
  /** 片段：最后候选之后保留多久（秒） */
  leadOut: number
  /** 片段最短时长（秒） */
  minDuration: number
  /** 相邻片段间隔小于此值则合并（秒） */
  mergeGap: number
  /** 只有弱候选的组，停留总时长小于此值则丢弃（秒） */
  weakGroupMin: number
  /** 开头这段时间内的候选不放大（秒） */
  skipStart: number
  /** 默认放大倍数 */
  defaultScale: number
  /** 最小放大倍数（纯停留组） */
  minScale: number
  /** 含点击或打字的组的最小放大倍数 */
  minScaleStrong: number
  /** 录制最后这段时间内的点击不算候选（多半是点「停止」）（秒） */
  ignoreEnd: number
  /** 外接框每侧边距（占外接框尺寸的比例） */
  fitMargin: number
  /** 片段数上限 */
  maxZooms: number
}

export const DEFAULT_AUTO_ZOOM: AutoZoomConfig = {
  dwellMin: 0.5,
  dwellMax: 2.5,
  dwellMoveRatio: 0.02,
  clusterGap: 1.5,
  clusterDistRatio: 0.25,
  leadIn: 0.4,
  leadOut: 1.0,
  minDuration: 1.5,
  mergeGap: 0.8,
  weakGroupMin: 0.8,
  skipStart: 0.5,
  defaultScale: 2.0,
  minScale: 1.25,
  minScaleStrong: 1.6,
  ignoreEnd: 0.8,
  fitMargin: 0.15,
  maxZooms: 40
}

export interface AutoZoomInput {
  frameW: number
  frameH: number
  /** 视频总时长（秒） */
  duration: number
}

interface Candidate {
  /** 起止时间；点击 tStart === tEnd */
  tStart: number
  tEnd: number
  x: number
  y: number
  strong: boolean
}

interface Group {
  cands: Candidate[]
}

function cursorAt(tel: Telemetry, t: number): { x: number; y: number } | null {
  const s = tel.samples
  if (s.length === 0) return null
  let lo = 0
  let hi = s.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (s[mid].t <= t) lo = mid
    else hi = mid - 1
  }
  return { x: s[lo].x, y: s[lo].y }
}

function findCandidates(
  tel: Telemetry,
  shortSide: number,
  duration: number,
  cfg: AutoZoomConfig
): Candidate[] {
  const out: Candidate[] = []
  for (const c of tel.clicks) {
    if (c.type === 'down' && c.t <= duration - cfg.ignoreEnd)
      out.push({ tStart: c.t, tEnd: c.t, x: c.x, y: c.y, strong: true })
  }

  // 打字段：强候选，覆盖整段；位置取插入点平均，没有则取段前最后一次点击，再没有取光标位置
  for (const seg of typingSegments(tel.keys)) {
    const carets = seg.keys.flatMap((k) => (k.caret ? [k.caret] : []))
    let pos: { x: number; y: number } | null = null
    if (carets.length > 0) {
      pos = {
        x: carets.reduce((a, c) => a + c.x, 0) / carets.length,
        y: carets.reduce((a, c) => a + c.y + c.h / 2, 0) / carets.length
      }
    } else {
      let lastClick: { x: number; y: number } | null = null
      for (const c of tel.clicks) {
        if (c.type === 'down' && c.t <= seg.tStart) lastClick = c
      }
      pos = lastClick ?? cursorAt(tel, seg.tStart)
    }
    if (pos) out.push({ tStart: seg.tStart, tEnd: seg.tEnd, x: pos.x, y: pos.y, strong: true })
  }

  // 停留：从 i 起向后扩展，只按移动阈值截断，得到完整静止段；仅 dwellMin ≤ 时长 ≤ dwellMax 才算停留候选（更久的是发呆/阅读，跳过）
  const s = tel.samples
  const thr = shortSide * cfg.dwellMoveRatio
  let i = 0
  while (i < s.length) {
    let minX = s[i].x
    let maxX = s[i].x
    let minY = s[i].y
    let maxY = s[i].y
    let sumX = s[i].x
    let sumY = s[i].y
    let j = i + 1
    while (j < s.length) {
      const nMinX = Math.min(minX, s[j].x)
      const nMaxX = Math.max(maxX, s[j].x)
      const nMinY = Math.min(minY, s[j].y)
      const nMaxY = Math.max(maxY, s[j].y)
      if (nMaxX - nMinX > thr || nMaxY - nMinY > thr) break
      minX = nMinX
      maxX = nMaxX
      minY = nMinY
      maxY = nMaxY
      sumX += s[j].x
      sumY += s[j].y
      j++
    }
    const n = j - i
    const dur = s[j - 1].t - s[i].t
    if (dur >= cfg.dwellMin) {
      // 一直停到录制结束的停留（多半是停在「停止」按钮上）不算
      if (dur <= cfg.dwellMax && s[j - 1].t <= duration - cfg.ignoreEnd)
        out.push({ tStart: s[i].t, tEnd: s[j - 1].t, x: sumX / n, y: sumY / n, strong: false })
      i = j
    } else {
      i++
    }
  }

  out.sort((a, b) => a.tStart - b.tStart || a.tEnd - b.tEnd)
  return out
}

function cluster(cands: Candidate[], shortSide: number, cfg: AutoZoomConfig): Group[] {
  const groups: Group[] = []
  const maxDist = shortSide * cfg.clusterDistRatio
  let cur: Group | null = null
  let lastEnd = 0
  for (const c of cands) {
    if (cur) {
      const last = cur.cands[cur.cands.length - 1]
      const gap = c.tStart - lastEnd
      const dist = Math.hypot(c.x - last.x, c.y - last.y)
      if (gap < cfg.clusterGap && dist < maxDist) {
        cur.cands.push(c)
        lastEnd = Math.max(lastEnd, c.tEnd)
        continue
      }
    }
    cur = { cands: [c] }
    groups.push(cur)
    lastEnd = c.tEnd
  }
  return groups
}

interface Segment {
  start: number
  end: number
  cands: Candidate[]
}

/** 组内点的外接框（加边距）在放大后完整落在画面里的最大倍数，限制在 [minScale, defaultScale]。 */
function fitScale(cands: Candidate[], input: AutoZoomInput, cfg: AutoZoomConfig): number {
  const floor = cands.some((c) => c.strong) ? cfg.minScaleStrong : cfg.minScale
  let minX = Infinity
  let maxX = -Infinity
  let minY = Infinity
  let maxY = -Infinity
  for (const c of cands) {
    minX = Math.min(minX, c.x)
    maxX = Math.max(maxX, c.x)
    minY = Math.min(minY, c.y)
    maxY = Math.max(maxY, c.y)
  }
  const bw = (maxX - minX) * (1 + 2 * cfg.fitMargin)
  const bh = (maxY - minY) * (1 + 2 * cfg.fitMargin)
  const fitW = bw > 0 ? input.frameW / bw : Infinity
  const fitH = bh > 0 ? input.frameH / bh : Infinity
  const fit = Math.min(fitW, fitH)
  return Math.max(floor, Math.min(cfg.defaultScale, fit))
}

function center(cands: Candidate[]): { x: number; y: number } {
  const xs = cands.map((c) => c.x)
  const ys = cands.map((c) => c.y)
  return { x: (Math.min(...xs) + Math.max(...xs)) / 2, y: (Math.min(...ys) + Math.max(...ys)) / 2 }
}

function centerDist(a: Candidate[], b: Candidate[]): number {
  const ca = center(a)
  const cb = center(b)
  return Math.hypot(ca.x - cb.x, ca.y - cb.y)
}

/**
 * 由鼠标轨迹自动生成缩放片段（PLAN-M1 第 4 节）。
 * 纯函数：同输入同输出，id 按序号（auto-1, auto-2 …）。
 */
export function generateAutoZooms(
  telemetry: Telemetry,
  input: AutoZoomInput,
  config: Partial<AutoZoomConfig> = {}
): ZoomRegion[] {
  const cfg: AutoZoomConfig = { ...DEFAULT_AUTO_ZOOM, ...config }
  const { frameW, frameH, duration } = input
  const shortSide = Math.min(frameW, frameH)
  if (!(duration > 0) || !(shortSide > 0)) return []

  // 1 候选点（开头 skipStart 内的不要）
  const cands = findCandidates(telemetry, shortSide, duration, cfg).filter((c) => c.tStart >= cfg.skipStart)
  // 2 聚类
  const groups = cluster(cands, shortSide, cfg)
  // 4 过滤：只有弱候选、停留总时长不足的组丢掉
  const kept = groups.filter((g) => {
    if (g.cands.some((c) => c.strong)) return true
    const dwell = g.cands.reduce((acc, c) => acc + (c.tEnd - c.tStart), 0)
    return dwell >= cfg.weakGroupMin
  })

  // 3 片段，最短时长，相邻合并
  let segs: Segment[] = kept.map((g) => {
    const start = g.cands[0].tStart - cfg.leadIn
    const lastEnd = Math.max(...g.cands.map((c) => c.tEnd))
    const end = Math.max(lastEnd + cfg.leadOut, start + cfg.minDuration)
    return { start, end, cands: g.cands }
  })
  const maxMergeDist = shortSide * cfg.clusterDistRatio
  const merged: Segment[] = []
  for (const sg of segs) {
    const prev = merged[merged.length - 1]
    if (prev && sg.start - prev.end < cfg.mergeGap && centerDist(prev.cands, sg.cands) < maxMergeDist) {
      prev.end = Math.max(prev.end, sg.end)
      prev.cands = prev.cands.concat(sg.cands)
    } else {
      merged.push({ ...sg })
    }
  }
  segs = merged

  // 限制在 [0, duration]，尽量保持最短时长
  const clamped: Segment[] = []
  for (const sg of segs) {
    let start = Math.max(0, sg.start)
    let end = Math.min(duration, sg.end)
    if (end - start < cfg.minDuration && duration >= cfg.minDuration) {
      if (start + cfg.minDuration <= duration) end = start + cfg.minDuration
      else {
        end = duration
        start = duration - cfg.minDuration
      }
    }
    if (end - start > 0) clamped.push({ start, end, cands: sg.cands })
  }

  // 任何情况下不重叠：最短时长补长、夹取都可能造成重叠，所以放在最后统一处理。
  // 在分界点切开（前一个不短于最短时长，后一个必要时向后补长）；切不开就并成一个（镜头平移交给弹簧）。
  clamped.sort((a, b) => a.start - b.start)
  const disjoint: Segment[] = []
  for (const sg of clamped) {
    const prev = disjoint[disjoint.length - 1]
    if (prev && prev.end > sg.start) {
      // 分界点：不早于后一个的开始，且保证前一个不短于最短时长；后一个不够长就向后补
      const b = Math.max(sg.start, prev.start + cfg.minDuration)
      const nextEnd = Math.min(duration, Math.max(sg.end, b + cfg.minDuration))
      if (b <= prev.end + 1e-9 && nextEnd - b >= cfg.minDuration - 1e-9) {
        prev.end = Math.min(prev.end, b)
        disjoint.push({ ...sg, start: b, end: nextEnd })
      } else {
        prev.end = Math.max(prev.end, sg.end)
        prev.cands = prev.cands.concat(sg.cands)
      }
    } else {
      disjoint.push({ ...sg })
    }
  }
  clamped.length = 0
  clamped.push(...disjoint)

  // 片段数上限：留下候选最多的，再按时间排序
  let limited = clamped
  if (limited.length > cfg.maxZooms) {
    limited = [...clamped]
      .sort((a, b) => b.cands.length - a.cands.length || a.start - b.start)
      .slice(0, cfg.maxZooms)
      .sort((a, b) => a.start - b.start)
  }

  return limited.map((sg, idx) => ({
    id: `auto-${idx + 1}`,
    start: sg.start,
    end: sg.end,
    scale: fitScale(sg.cands, input, cfg),
    focus: 'follow',
    origin: 'auto'
  }))
}

/** 重新生成后与现有片段合并：保留所有 manual；与 manual 时间重叠的 auto 丢弃；按 start 排序。 */
export function mergeWithManual(existing: ZoomRegion[], generated: ZoomRegion[]): ZoomRegion[] {
  const manual = existing.filter((z) => z.origin === 'manual')
  const autos = generated.filter(
    (g) => g.origin !== 'manual' && !manual.some((m) => g.start < m.end && g.end > m.start)
  )
  return [...manual, ...autos].sort((a, b) => a.start - b.start)
}
