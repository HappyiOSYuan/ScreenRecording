import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PermissionStatus } from '@shared/ipc'
import { forAllAsync, type Rand } from '../../core/__fixtures__/random'
import type { RecorderService } from './RecorderService'
import { registerRecorderIpc, type RecorderUi } from './ipc'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, shell: {} }))
vi.mock('../logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const platform = process.platform
const setPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value })
}
afterEach(() => setPlatform(platform))

const MIC = ['granted', 'denied', 'restricted', 'notDetermined'] as const

function attempt(r: Rand) {
  return {
    screen: r.bool(0.8),
    accessibility: r.bool(0.5),
    mic: r.bool(),
    status: r.pick(MIC),
    /** 请求授权后的结果；null = 请求本身失败 */
    after: r.pick([...MIC, null])
  }
}

describe('属性：开始录制前的权限', () => {
  it('[录制中弹麦克风授权框打断录制；辅助功能失效没有提醒] 任意连续开始的序列', async () => {
    await forAllAsync(
      300,
      (r) => ({ os: r.pick(['darwin', 'win32'] as const), attempts: Array.from({ length: r.int(1, 8) }, () => attempt(r)) }),
      async ({ os, attempts }) => {
        setPlatform(os)
        let cur = attempts[0]
        let log: string[] = []
        const status = (mic: PermissionStatus['microphone']): PermissionStatus => ({
          screen: cur.screen,
          accessibility: cur.accessibility,
          microphone: mic,
          micName: 'Test Mic'
        })
        const service = {
          state: 'idle',
          on: () => undefined,
          reset: () => undefined,
          lockListing: async () => () => undefined,
          permissions: async () => status(cur.status),
          requestPermission: async () => {
            log.push('request')
            if (cur.after === null) throw new Error('request failed')
            return status(cur.after)
          },
          start: async (o: { mic: boolean }) => void log.push(`start mic=${o.mic}`)
        }
        const ui = { showPermissions: () => log.push('prompt'), showCountdown: async () => void log.push('countdown') }
        const flow = registerRecorderIpc(service as unknown as RecorderService, ui as unknown as RecorderUi, '')
        let reminded = false
        for (cur of attempts) {
          log = []
          const result = await flow.begin({ target: { display: 1 }, mic: cur.mic, systemAudio: true })
          const noScreen = os === 'darwin' && !cur.screen
          const remind = !noScreen && os === 'darwin' && !cur.accessibility && !reminded
          if (remind) reminded = true
          if (noScreen || remind) {
            expect(result).toEqual({ started: false, reason: 'permission' })
            expect(log).toEqual(['prompt'])
            continue
          }
          const ask = cur.mic && cur.status === 'notDetermined'
          const granted = cur.mic && (ask ? cur.after : cur.status) === 'granted'
          // 授权请求只能在倒计时之前
          expect(log).toEqual([...(ask ? ['request'] : []), 'countdown', `start mic=${granted}`])
          expect(result.started).toBe(true)
        }
      }
    )
  })
})
