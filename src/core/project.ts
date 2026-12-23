import { t } from '../shared/i18n/core'
import { generateAutoZooms } from './autoZoom'
import type {
  BackgroundSettings,
  CursorSettings,
  ExportSettings,
  FrameSettings,
  Project,
  RecordingMeta,
  Telemetry,
  ZoomRegion
} from './types'

/** 当前工程文件版本。升级时 +1，并在 migrate 里补一步。 */
export const PROJECT_VERSION = 1

export const DEFAULT_BACKGROUND: BackgroundSettings = { type: 'gradient', value: 'preset-3' }
export const DEFAULT_FRAME: FrameSettings = { padding: 0.08, radius: 12, shadow: 0.5 }
export const DEFAULT_CURSOR: CursorSettings = { size: 1.5, smoothing: 0.5, click: 'ripple', hideWhenIdle: true }
export const DEFAULT_EXPORT: ExportSettings = { preset: '1080p' }

export class ProjectError extends Error {}

/** 录制时长（秒）：meta.durationSec，其次轨迹最后时刻，最后 frames / fps。 */
export function recordingDuration(meta: RecordingMeta, telemetry: Telemetry): number {
  if (typeof meta.durationSec === 'number' && meta.durationSec > 0) return meta.durationSec
  const lastT = telemetry.samples.length ? telemetry.samples[telemetry.samples.length - 1].t : 0
  if (lastT > 0) return lastT
  return meta.fps > 0 ? meta.frames / meta.fps : 0
}

/**
 * 新建工程：默认值按 PLAN-M1 3.2；缩放片段由 generateAutoZooms 生成；trim = [0, 时长]。
 * videoFile 是录制文件夹内的视频文件名（相对路径）。
 */
export function createProject(
  meta: RecordingMeta,
  telemetry: Telemetry,
  videoFile = 'screen.mp4'
): Project {
  const duration = recordingDuration(meta, telemetry)
  return {
    version: PROJECT_VERSION,
    source: { video: videoFile, cursor: 'cursor.jsonl', meta: 'meta.json' },
    trim: { start: 0, end: duration },
    zooms: generateAutoZooms(telemetry, {
      frameW: meta.sizePixels.w,
      frameH: meta.sizePixels.h,
      duration
    }),
    background: { ...DEFAULT_BACKGROUND },
    frame: { ...DEFAULT_FRAME },
    cursor: { ...DEFAULT_CURSOR },
    export: { ...DEFAULT_EXPORT }
  }
}

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)
const num = (v: unknown, def: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? v : def
const str = (v: unknown, def: string): string => (typeof v === 'string' ? v : def)
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], def: T): T =>
  typeof v === 'string' && (allowed as readonly string[]).includes(v) ? (v as T) : def

function parseZoom(v: unknown, index: number): ZoomRegion {
  if (!isObj(v)) throw new ProjectError(t('zooms[{index}] 不是对象', { index }))
  const start = v.start
  const end = v.end
  if (typeof start !== 'number' || !Number.isFinite(start))
    throw new ProjectError(t('zooms[{index}].start 不是数字', { index }))
  if (typeof end !== 'number' || !Number.isFinite(end))
    throw new ProjectError(t('zooms[{index}].end 不是数字', { index }))
  let focus: ZoomRegion['focus'] = 'follow'
  if (isObj(v.focus) && typeof v.focus.x === 'number' && typeof v.focus.y === 'number') {
    focus = { x: v.focus.x, y: v.focus.y }
  }
  return {
    id: str(v.id, `z${index + 1}`),
    start,
    end,
    scale: num(v.scale, 2),
    focus,
    origin: oneOf(v.origin, ['auto', 'manual'] as const, 'manual')
  }
}

/** 版本迁移：按版本号逐步升级到 PROJECT_VERSION。目前只有 v1，留好结构。 */
function migrate(raw: Obj, from: number): Obj {
  let cur = raw
  for (let v = from; v < PROJECT_VERSION; v++) {
    const step = MIGRATIONS[v]
    if (!step) throw new ProjectError(t('缺少 v{from} → v{to} 的迁移', { from: v, to: v + 1 }))
    cur = step(cur)
  }
  return cur
}
const MIGRATIONS: Record<number, (p: Obj) => Obj> = {}

/**
 * 校验并解析工程 JSON：手写校验；缺字段补默认；version 高于当前报错；低于当前先迁移。
 * 关键字段（source、trim、zooms 里的时间）类型不对时抛 ProjectError。
 */
export function parseProject(json: unknown): Project {
  if (!isObj(json)) throw new ProjectError(t('工程文件不是对象'))
  const version = json.version === undefined ? PROJECT_VERSION : json.version
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1)
    throw new ProjectError(t('version 无效'))
  if (version > PROJECT_VERSION)
    throw new ProjectError(t('工程文件版本 {version} 高于当前支持的 {supported}，请升级应用', { version, supported: PROJECT_VERSION }))
  const o = version < PROJECT_VERSION ? migrate(json, version) : json

  const src = isObj(o.source) ? o.source : {}
  const trim = isObj(o.trim) ? o.trim : {}
  const zoomsRaw = o.zooms === undefined ? [] : o.zooms
  if (!Array.isArray(zoomsRaw)) throw new ProjectError(t('zooms 不是数组'))
  const bg = isObj(o.background) ? o.background : {}
  const fr = isObj(o.frame) ? o.frame : {}
  const cu = isObj(o.cursor) ? o.cursor : {}
  const ex = isObj(o.export) ? o.export : {}

  return {
    version: PROJECT_VERSION,
    source: {
      video: str(src.video, 'screen.mp4'),
      cursor: str(src.cursor, 'cursor.jsonl'),
      meta: str(src.meta, 'meta.json')
    },
    trim: { start: num(trim.start, 0), end: num(trim.end, 0) },
    zooms: zoomsRaw.map(parseZoom),
    background: {
      type: oneOf(bg.type, ['color', 'gradient', 'wallpaper'] as const, DEFAULT_BACKGROUND.type),
      value: str(bg.value, DEFAULT_BACKGROUND.value)
    },
    frame: {
      padding: num(fr.padding, DEFAULT_FRAME.padding),
      radius: num(fr.radius, DEFAULT_FRAME.radius),
      shadow: num(fr.shadow, DEFAULT_FRAME.shadow)
    },
    cursor: {
      size: num(cu.size, DEFAULT_CURSOR.size),
      smoothing: num(cu.smoothing, DEFAULT_CURSOR.smoothing),
      click: oneOf(cu.click, ['ripple', 'none'] as const, DEFAULT_CURSOR.click),
      // 旧工程没有这个字段：保持关闭（新建工程才默认开启）
      hideWhenIdle: typeof cu.hideWhenIdle === 'boolean' ? cu.hideWhenIdle : false
    },
    export: { preset: oneOf(ex.preset, ['1080p', 'source'] as const, DEFAULT_EXPORT.preset) }
  }
}

/** 序列化：2 空格缩进，键顺序固定（先按 Project 的字段顺序重建一遍）。 */
export function serializeProject(p: Project): string {
  const ordered = {
    version: p.version,
    source: { video: p.source.video, cursor: p.source.cursor, meta: p.source.meta },
    trim: { start: p.trim.start, end: p.trim.end },
    zooms: p.zooms.map((z) => ({
      id: z.id,
      start: z.start,
      end: z.end,
      scale: z.scale,
      focus: z.focus === 'follow' ? 'follow' : { x: z.focus.x, y: z.focus.y },
      origin: z.origin
    })),
    background: { type: p.background.type, value: p.background.value },
    frame: { padding: p.frame.padding, radius: p.frame.radius, shadow: p.frame.shadow },
    cursor: {
      size: p.cursor.size,
      smoothing: p.cursor.smoothing,
      click: p.cursor.click,
      hideWhenIdle: p.cursor.hideWhenIdle
    },
    export: { preset: p.export.preset }
  }
  return JSON.stringify(ordered, null, 2) + '\n'
}
