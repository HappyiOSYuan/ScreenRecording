import { appendFileSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { APP_NAME } from '@shared/app'

// mac：~/Library/Logs/<APP_NAME>；Windows：%LOCALAPPDATA%\<APP_NAME>\logs
// 开发版/测试可用 SCREENRECORDING_LOG_DIR 指到独立目录（打包版忽略，见下）
const override = process.env['SCREENRECORDING_LOG_DIR']
const dir =
  override && process.defaultApp
    ? override
    : process.platform === 'win32'
    ? join(process.env['LOCALAPPDATA'] ?? join(homedir(), 'AppData', 'Local'), APP_NAME, 'logs')
    : join(homedir(), 'Library', 'Logs', APP_NAME)
const file = join(dir, 'main.log')
const dev = !!process.env['ELECTRON_RENDERER_URL']

function write(level: string, message: string): void {
  const line = `${new Date().toISOString()} [${level}] ${message}\n`
  try {
    mkdirSync(dir, { recursive: true })
    appendFileSync(file, line)
  } catch {
    // 日志写失败不能影响主流程
  }
  if (dev) process.stderr.write(line)
}

export const log = {
  info: (message: string): void => write('info', message),
  warn: (message: string): void => write('warn', message),
  error: (message: string): void => write('error', message)
}
