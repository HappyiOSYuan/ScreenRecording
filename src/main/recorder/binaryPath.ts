import { join } from 'node:path'
import { app } from 'electron'

/** sck-recorder 二进制路径：打包后在 resources/bin，开发时在项目的 resources/bin。 */
export function recorderBinaryPath(): string {
  if (app.isPackaged) return join(process.resourcesPath, 'bin', 'sck-recorder')
  return join(app.getAppPath(), 'resources', 'bin', 'sck-recorder')
}
