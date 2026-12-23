import { type CursorTrack, sampleCursor } from './cursorTrack'
import { criticallyDamped, type SpringParams, type SpringState, stepSpring } from './spring'
import { resolveSegmentCarets, typingSegments } from './telemetry'
import type { KeyEvent, ZoomRegion } from './types'

export interface CameraTrack {
  dt: number
  count: number
  scale: Float64Array
  cx: Float64Array
  cy: Float64Array
  /** 记录用：生成时传入的裁剪范围；不影响模拟（镜头始终从源时间 0 起算） */
  trim?: { start: number; end: number }
}

export interface CameraInput {
  zooms: ZoomRegion[]
  cursor: CursorTrack
  frameW: number
  frameH: number
  duration: number
  /** 按键事件：打字段内、有插入点时，follow 跟随插入点而不是光标 */
  keys?: KeyEvent[]
  trim?: { start: number; end: number }
}

export interface CameraOptions {
  dt?: number
  /** 缩放弹簧 */
  scaleSpring?: SpringParams
  /** 平移弹簧 */
  panSpring?: SpringParams
  /** 死区：光标在视口中间这一比例内，目标中心不变 */
  deadZone?: number
}

export const CAMERA_DT = 1 / 240
const DEFAULT_SCALE_SPRING = criticallyDamped(120)
const DEFAULT_PAN_SPRING = criticallyDamped(80)
const DEFAULT_DEAD_ZONE = 0.6

export interface CameraPose {
  scale: number
  cx: number
  cy: number
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/** 视口中心夹紧到画面内：放大 s 倍时视口宽 frameW/s。 */
function clampCenter(c: number, frame: number, s: number): number {
  const half = frame / (2 * s)
  return clamp(c, half, frame - half)
}

/**
 * 预计算镜头时间线：按固定步长从 0 模拟到 duration，scale 与中心各用临界阻尼弹簧逼近目标。
 * 目标：片段外 scale=1、中心=画面中心；片段内 scale=片段倍数；
 *  - focus 'follow'：保持一个「目标中心」，平滑后光标仍在以它为中心、占视口 60% 的死区内时不动；
 *    出了死区，只把目标中心挪到刚好让光标贴着死区边缘（避免每个微小移动都带动镜头）
 *  - focus {x,y}：固定点（0–1）
 *  目标中心与实际中心都夹紧到视口不出画面。
 * 结果是 (zooms, cursor, 画面尺寸, 时长) 的纯函数，之后随意取样都一致。
 */
export function buildCameraTrack(input: CameraInput, opts: CameraOptions = {}): CameraTrack {
  const dt = opts.dt ?? CAMERA_DT
  const scaleSpring = opts.scaleSpring ?? DEFAULT_SCALE_SPRING
  const panSpring = opts.panSpring ?? DEFAULT_PAN_SPRING
  const dead = opts.deadZone ?? DEFAULT_DEAD_ZONE
  const { frameW, frameH, duration, cursor } = input
  const zooms = [...input.zooms].sort((a, b) => a.start - b.start)

  const count = Math.max(1, Math.floor(duration / dt + 1e-9) + 1)
  const scaleArr = new Float64Array(count)
  const cxArr = new Float64Array(count)
  const cyArr = new Float64Array(count)

  const sS: SpringState = { x: 1, v: 0 }
  const sX: SpringState = { x: frameW / 2, v: 0 }
  const sY: SpringState = { x: frameH / 2, v: 0 }
  let tcx = frameW / 2
  let tcy = frameH / 2
  let zi = 0
  const typing = typingSegments(input.keys ?? []).map((seg) => ({ ...seg, carets: resolveSegmentCarets(seg.keys) }))
  let ti = 0
  // 打字段内的按键下标：ki 是第 kiSeg 段里第一个（从 1 起）时间晚于 t 的按键；t 单调，只前进不回头
  let kiSeg = -1
  let ki = 1

  for (let i = 0; i < count; i++) {
    const t = i * dt
    // 当前片段：start <= t < end（片段可能重叠，取起点最晚且仍有效者）
    while (zi < zooms.length && zooms[zi].end <= t) zi++
    let active: ZoomRegion | null = null
    for (let k = zi; k < zooms.length && zooms[k].start <= t; k++) {
      if (zooms[k].end > t) active = zooms[k]
    }

    let targetScale = 1
    if (active) {
      targetScale = Math.max(1, active.scale)
      if (active.focus === 'follow') {
        while (ti < typing.length && typing[ti].tEnd < t) ti++
        let target: { x: number; y: number } | null = null
        if (ti < typing.length && typing[ti].tStart <= t) {
          // 打字段内：取 t 之前最后一个按键的有效插入点（自己的，没有则取段内时间最近的），t 之前没有按键则取段内第一个
          const ks = typing[ti].keys
          const eff = typing[ti].carets
          // 插入点整段要么全有要么全无（resolveSegmentCarets），所以取 ki 的前一个即可
          if (kiSeg !== ti) {
            kiSeg = ti
            ki = 1
          }
          while (ki < ks.length && !(ks[ki].t > t)) ki++
          const c = eff[ki - 1]
          if (c) target = { x: c.x, y: c.y + c.h / 2 }
        }
        if (target || cursor.count > 0) {
          const p = target ?? sampleCursor(cursor, t)
          const halfDeadW = (frameW / targetScale) * dead * 0.5
          const halfDeadH = (frameH / targetScale) * dead * 0.5
          const dx = p.x - tcx
          const dy = p.y - tcy
          if (dx > halfDeadW) tcx += dx - halfDeadW
          else if (dx < -halfDeadW) tcx += dx + halfDeadW
          if (dy > halfDeadH) tcy += dy - halfDeadH
          else if (dy < -halfDeadH) tcy += dy + halfDeadH
        }
      } else {
        tcx = active.focus.x * frameW
        tcy = active.focus.y * frameH
      }
      tcx = clampCenter(tcx, frameW, targetScale)
      tcy = clampCenter(tcy, frameH, targetScale)
    } else {
      tcx = frameW / 2
      tcy = frameH / 2
    }

    stepSpring(sS, targetScale, scaleSpring, dt)
    stepSpring(sX, tcx, panSpring, dt)
    stepSpring(sY, tcy, panSpring, dt)

    // 弹簧数值误差保险：scale >= 1，中心夹紧到当前 scale 下的视口
    if (sS.x < 1) {
      sS.x = 1
      sS.v = Math.max(0, sS.v)
    }
    sX.x = clampCenter(sX.x, frameW, sS.x)
    sY.x = clampCenter(sY.x, frameH, sS.x)

    scaleArr[i] = sS.x
    cxArr[i] = sX.x
    cyArr[i] = sY.x
  }

  return { dt, count, scale: scaleArr, cx: cxArr, cy: cyArr, trim: input.trim }
}

/** 取 t 时刻的镜头；两步之间线性插值，t 超范围取端点。不依赖调用历史。 */
export function sampleCamera(track: CameraTrack, t: number): CameraPose {
  const f = t / track.dt
  const last = track.count - 1
  if (!(f > 0)) return { scale: track.scale[0], cx: track.cx[0], cy: track.cy[0] }
  if (f >= last) return { scale: track.scale[last], cx: track.cx[last], cy: track.cy[last] }
  const i = Math.floor(f)
  const u = f - i
  return {
    scale: track.scale[i] + (track.scale[i + 1] - track.scale[i]) * u,
    cx: track.cx[i] + (track.cx[i + 1] - track.cx[i]) * u,
    cy: track.cy[i] + (track.cy[i + 1] - track.cy[i]) * u
  }
}
