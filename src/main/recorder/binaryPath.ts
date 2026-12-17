import { join } from 'node:path'
import { app } from 'electron'

/**
 * 录制程序路径：mac 是 sck-recorder，Windows 是 wgc-recorder.exe。
 * 打包后在 resources/bin；开发时在项目的 resources/bin（Windows 在 resources/bin/win32-x64）。
 */
export function recorderBinaryPath(): string {
  if (process.platform === 'win32') {
    if (app.isPackaged) return join(process.resourcesPath, 'bin', 'wgc-recorder.exe')
    return join(app.getAppPath(), 'resources', 'bin', 'win32-x64', 'wgc-recorder.exe')
  }
  if (app.isPackaged) return join(process.resourcesPath, 'bin', 'sck-recorder')
  return join(app.getAppPath(), 'resources', 'bin', 'sck-recorder')
}
