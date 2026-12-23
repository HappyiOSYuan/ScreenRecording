// 麦克风这次能不能用。主进程（开始录制）和控制条（提示）共用同一套判断。
import type { PermissionStatus } from './ipc'

export type MicProblem = 'unauthorized' | 'no-device'

/**
 * perms 为 null（查不到）按未知处理；notDetermined 且有设备也返回 null（还没问过用户）。
 * 未授权优先于没有设备。例外是 Windows：没有输入设备时录制程序同样报 denied，但不给 micName；
 * 隐私里被关时设备名仍然给出（见 native/recorder-win/Commands.cs），所以能区分。
 */
export function micProblem(perms: PermissionStatus | null, platform: string): MicProblem | null {
  if (!perms) return null
  const noDevice = !perms.micName?.trim()
  if (perms.microphone === 'denied' && platform === 'win32' && noDevice) return 'no-device'
  if (perms.microphone === 'denied' || perms.microphone === 'restricted') return 'unauthorized'
  return perms.microphone === 'granted' && noDevice ? 'no-device' : null
}
