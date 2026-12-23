// 工程文件读写：只允许操作录制根目录下、或通过 allow() 加入允许列表的目录。
// 路径一律 realpath 后比较，防止用 .. 或符号链接逃出去。原始录制文件只读，编辑状态只写 project.json。
import { t } from '@shared/i18n/core'
import { readFile, realpath, rename, stat, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { parseProject, serializeProject } from '@core/project'
import type { RecordingMeta } from '@core/types'
import type { Project } from '@core/types'

export interface LoadedProjectData {
  meta: RecordingMeta
  cursorText: string
  project: Project | null
  videoPath: string
}

async function toReal(p: string): Promise<string | null> {
  try {
    return await realpath(p)
  } catch {
    return null
  }
}

export class ProjectStore {
  private readonly extra = new Set<string>()

  constructor(private readonly recordingsRoot: string) {}

  /** 把一个目录加入允许列表（用户通过「打开」选择的录制文件夹）。目录必须存在。 */
  async allow(dir: string): Promise<void> {
    const real = await toReal(dir)
    if (!real) throw new Error(t('目录不存在：{dir}', { dir }))
    this.extra.add(real)
  }

  private async resolve(dir: string): Promise<string> {
    if (typeof dir !== 'string' || dir === '') throw new Error(t('录制目录无效'))
    const real = await toReal(dir)
    if (!real) throw new Error(t('录制目录不存在：{dir}', { dir }))
    const rootReal = await toReal(this.recordingsRoot)
    const roots = rootReal ? [rootReal, ...this.extra] : [...this.extra]
    const ok = roots.some((r) => real === r || real.startsWith(r.endsWith(sep) ? r : r + sep))
    if (!ok) throw new Error(t('不允许访问该目录：{dir}', { dir }))
    return real
  }

  async load(dir: string): Promise<LoadedProjectData> {
    const real = await this.resolve(dir)
    const meta = JSON.parse(await readFile(join(real, 'meta.json'), 'utf8')) as RecordingMeta
    const cursorText = await readFile(join(real, 'cursor.jsonl'), 'utf8')
    let project: Project | null = null
    try {
      project = parseProject(JSON.parse(await readFile(join(real, 'project.json'), 'utf8')))
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
    const videoName = project?.source.video ?? 'screen.mp4'
    const videoPath = join(real, videoName)
    await stat(videoPath) // 视频不存在直接报错
    return { meta, cursorText, project, videoPath }
  }

  /** 校验后原子写入：先写 project.json.tmp 再 rename。 */
  async save(dir: string, json: unknown): Promise<void> {
    const real = await this.resolve(dir)
    const text = serializeProject(parseProject(json))
    const tmp = join(real, 'project.json.tmp')
    await writeFile(tmp, text, 'utf8')
    await rename(tmp, join(real, 'project.json'))
  }
}
