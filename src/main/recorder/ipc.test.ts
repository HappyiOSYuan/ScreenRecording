import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PermissionStatus } from '@shared/ipc'
import type { RecorderService } from './RecorderService'
import { registerRecorderIpc, type RecorderUi } from './ipc'

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, shell: {} }))
vi.mock('../logger', () => ({ log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }))

const platform = process.platform
const setPlatform = (value: NodeJS.Platform): void => {
  Object.defineProperty(process, 'platform', { value })
}

beforeEach(() => setPlatform('darwin'))
afterEach(() => setPlatform(platform))

function make(perms: Partial<PermissionStatus>) {
  const status: PermissionStatus = { screen: true, accessibility: true, microphone: 'granted', ...perms }
  const service = {
    state: 'idle',
    on: vi.fn(),
    reset: vi.fn(),
    lockListing: vi.fn(async () => () => undefined),
    permissions: vi.fn(async () => status),
    start: vi.fn(async () => undefined)
  }
  const ui = { showPermissions: vi.fn(), showCountdown: vi.fn(async () => undefined) }
  const flow = registerRecorderIpc(service as unknown as RecorderService, ui as unknown as RecorderUi, '')
  const begin = () => flow.begin({ target: { display: 1 }, mic: false, systemAudio: true })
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
