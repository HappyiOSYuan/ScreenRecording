import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 每次启动用独立的 userData：并行/连续启动的 Electron 实例不抢同一个 Chromium 配置目录（锁、缓存）。 */
export const isolatedUserData = (): string => `--user-data-dir=${mkdtempSync(join(tmpdir(), 'sr-ud-'))}`

/** 每次启动的环境变量：日志目录也指到各自的 tmp，多个实例不写同一个 main.log。 */
export const isolatedLogEnv = (): Record<string, string> => ({
  SCREENRECORDING_LOG_DIR: mkdtempSync(join(tmpdir(), 'sr-log-'))
})
