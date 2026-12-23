import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionStatus } from '@shared/ipc'
import type { RecorderService } from './RecorderService'
import { registerRecorderIpc, type RecorderUi } from './ipc'
import { log } from '../logger'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, shell: {} }))
vi.mock('../logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const platform = process.platform
const setPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value })
}

beforeEach(() => setPlatform('darwin'))
afterEach(() => setPlatform(platform))

function make(perms: Partial<PermissionStatus>) {
  const status: PermissionStatus = { screen: true, accessibility: true, microphone: 'granted', micName: 'Test Mic', ...perms }
  const service = {
    state: 'idle',
    on: vi.fn(),
    reset: vi.fn(),
    lockListing: vi.fn(async () => () => undefined),
    permissions: vi.fn(async () => status),
    requestPermission: vi.fn(async () => status),
    start: vi.fn(async () => undefined)
  }
  const ui = { showPermissions: vi.fn(), showCountdown: vi.fn(async () => undefined) }
  const flow = registerRecorderIpc(service as unknown as RecorderService, ui as unknown as RecorderUi, '')
  const begin = (mic = false) => flow.begin({ target: { display: 1 }, mic, systemAudio: true })
  return { begin, service, ui, status }
}

const blocked = { started: false, reason: 'permission' }

describe('开始录制时的权限检查', () => {
  it('缺辅助功能：第一次弹权限窗口，第二次放行', async () => {
    const { begin, service, ui } = make({ accessibility: false })
    expect(await begin()).toEqual(blocked)
    expect(ui.showPermissions).toHaveBeenCalledTimes(1)
    expect(ui.showCountdown).not.toHaveBeenCalled()
    expect(service.start).not.toHaveBeenCalled()

    expect(await begin()).toEqual({ started: true })
    expect(await begin()).toEqual({ started: true })
    expect(ui.showPermissions).toHaveBeenCalledTimes(1)
    expect(service.start).toHaveBeenCalledTimes(2)
  })

  it('已授权：不拦', async () => {
    const { begin, ui } = make({})
    expect(await begin()).toEqual({ started: true })
    expect(ui.showPermissions).not.toHaveBeenCalled()
  })

  it('Windows：不拦', async () => {
    setPlatform('win32')
    const { begin, ui } = make({ screen: false, accessibility: false })
    expect(await begin()).toEqual({ started: true })
    expect(ui.showPermissions).not.toHaveBeenCalled()
  })

  it('缺录屏权限：每次都拦，且不占用辅助功能的那一次提醒', async () => {
    const { begin, service, ui, status } = make({ screen: false, accessibility: false })
    expect(await begin()).toEqual(blocked)
    expect(await begin()).toEqual(blocked)
    expect(ui.showPermissions).toHaveBeenCalledTimes(2)
    expect(service.start).not.toHaveBeenCalled()

    status.screen = true
    expect(await begin()).toEqual(blocked)
    expect(await begin()).toEqual({ started: true })
    expect(ui.showPermissions).toHaveBeenCalledTimes(3)
  })
})

describe('开始录制时的麦克风', () => {
  const started = (mic: boolean) => expect.objectContaining({ mic })

  it('有设备且已授权：带麦克风', async () => {
    const { begin, service } = make({})
    expect(await begin(true)).toEqual({ started: true })
    expect(service.start).toHaveBeenCalledWith(started(true))
  })

  it('没有设备：不带麦克风，记一行日志，倒计时照常', async () => {
    const { begin, service, ui } = make({ micName: undefined })
    expect(await begin(true)).toEqual({ started: true, micSkipped: 'no-device' })
    expect(service.start).toHaveBeenCalledWith(started(false))
    expect(ui.showCountdown).toHaveBeenCalledTimes(1)
    expect(log.info).toHaveBeenCalledWith('没有麦克风设备，本次录制不含麦克风')
  })

  it('没有设备但没勾麦克风：不报跳过', async () => {
    const { begin } = make({ micName: undefined })
    expect(await begin(false)).toEqual({ started: true })
  })

  it('未授权优先于没有设备', async () => {
    const { begin, service } = make({ microphone: 'denied', micName: undefined })
    expect(await begin(true)).toEqual({ started: true, micSkipped: 'unauthorized' })
    expect(service.start).toHaveBeenCalledWith(started(false))
  })

  it('Windows：denied 且没有设备名按没有设备处理', async () => {
    setPlatform('win32')
    const { begin } = make({ microphone: 'denied', micName: undefined })
    expect(await begin(true)).toEqual({ started: true, micSkipped: 'no-device' })
  })

  it('刚请求过授权：按请求后的结果判断', async () => {
    const { begin, service } = make({ microphone: 'notDetermined', micName: undefined })
    service.requestPermission.mockResolvedValueOnce({ screen: true, accessibility: true, microphone: 'granted', micName: 'Test Mic' })
    expect(await begin(true)).toEqual({ started: true })
    expect(service.start).toHaveBeenCalledWith(started(true))

    service.requestPermission.mockResolvedValueOnce({ screen: true, accessibility: true, microphone: 'granted' })
    expect(await begin(true)).toEqual({ started: true, micSkipped: 'no-device' })
  })

  it('请求授权失败：按未授权', async () => {
    const { begin, service } = make({ microphone: 'notDetermined' })
    service.requestPermission.mockRejectedValueOnce(new Error('x'))
    expect(await begin(true)).toEqual({ started: true, micSkipped: 'unauthorized' })
  })
})
