// 路径与目录命名：纯 Node，不依赖 electron（便于单测）。
import { t } from '../shared/i18n/core'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { APP_NAME } from '@shared/app'

/**
 * 录制根目录：mac 是 ~/Movies/<APP_NAME>/；Windows 是「视频」文件夹（videosDir，即 app.getPath('videos')）下的 <APP_NAME>。
 * 环境变量 SCREENRECORDING_RECORDINGS_ROOT 只在开发版（未打包）生效。
 */
export function resolveRecordingsRoot(
  env: NodeJS.ProcessEnv,
  isPackaged: boolean,
  platform: NodeJS.Platform = process.platform,
  videosDir?: string
): string {
  const override = env['SCREENRECORDING_RECORDINGS_ROOT']
  if (!isPackaged && override) return override
  if (platform === 'win32') return join(videosDir ?? join(homedir(), 'Videos'), APP_NAME)
  return join(homedir(), 'Movies', APP_NAME)
}

/** 录制程序路径。环境变量 SCREENRECORDING_RECORDER_BIN 只在开发版（未打包）生效。 */
export function resolveRecorderBinary(defaultPath: string, env: NodeJS.ProcessEnv, isPackaged: boolean): string {
  const override = env['SCREENRECORDING_RECORDER_BIN']
  if (!isPackaged && override) return override
  return defaultPath
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** 会话目录名 YYYY-MM-DD_HH-mm-ss（本地时间）。 */
export function sessionDirName(date: Date): string {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`
  )
}

/** 在录制根目录下新建会话目录；重名加 -2、-3……。 */
export async function createSessionDir(root: string, now: Date = new Date()): Promise<string> {
  await mkdir(root, { recursive: true })
  const base = sessionDirName(now)
  for (let i = 1; i < 1000; i++) {
    const dir = join(root, i === 1 ? base : `${base}-${i}`)
    try {
      await mkdir(dir)
      return dir
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
    }
  }
  throw new Error(t('无法创建会话目录：重名过多'))
}
