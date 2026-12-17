import cursorRaw from './cursor.jsonl?raw'
import metaRaw from './meta.json?raw'
import real1142Cursor from './real-1142/cursor.jsonl?raw'
import real1142Meta from './real-1142/meta.json?raw'
import real1341Cursor from './real-1341/cursor.jsonl?raw'
import real1341Meta from './real-1341/meta.json?raw'
import type { RecordingMeta } from '../types'

/** 仅供测试使用。读取 spike 录的真实素材副本（cursor.jsonl 含瞬移，是脚本化的 4 个停留点）。 */
export const fixtureCursorText = (): string => cursorRaw
export const fixtureMeta = (): RecordingMeta => JSON.parse(metaRaw) as RecordingMeta

/** 2026-12-17 11:42 用户真实录制（窗口模式，2560×1426），只含 cursor.jsonl 与 meta.json。 */
export const real1142 = (): { cursorText: string; meta: RecordingMeta } => ({
  cursorText: real1142Cursor,
  meta: JSON.parse(real1142Meta) as RecordingMeta
})

/** 2026-12-17 13:41 用户真实录制（窗口模式，打字 + 点击），只含 cursor.jsonl 与 meta.json。 */
export const real1341 = (): { cursorText: string; meta: RecordingMeta } => ({
  cursorText: real1341Cursor,
  meta: JSON.parse(real1341Meta) as RecordingMeta
})
