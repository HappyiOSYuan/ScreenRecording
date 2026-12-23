import { describe, expect, it } from 'vitest'
import type { PermissionStatus } from './ipc'
import { micProblem } from './mic'

const perms = (microphone: PermissionStatus['microphone'], micName?: string): PermissionStatus => ({
  screen: true,
  accessibility: true,
  microphone,
  micName
})

describe('micProblem', () => {
  it('查不到权限：未知，不提示', () => {
    expect(micProblem(null, 'darwin')).toBeNull()
  })

  it('mac：granted 且没有设备名（含全空白）才算没有设备', () => {
    expect(micProblem(perms('granted'), 'darwin')).toBe('no-device')
    expect(micProblem(perms('granted', '  '), 'darwin')).toBe('no-device')
    expect(micProblem(perms('granted', 'USB'), 'darwin')).toBeNull()
    expect(micProblem(perms('notDetermined'), 'darwin')).toBeNull()
  })

  it('mac：未授权优先于没有设备', () => {
    expect(micProblem(perms('denied'), 'darwin')).toBe('unauthorized')
    expect(micProblem(perms('restricted'), 'darwin')).toBe('unauthorized')
    expect(micProblem(perms('denied', 'USB'), 'darwin')).toBe('unauthorized')
  })

  it('Windows：denied 时按有没有设备名区分', () => {
    expect(micProblem(perms('denied'), 'win32')).toBe('no-device')
    expect(micProblem(perms('denied', 'USB'), 'win32')).toBe('unauthorized')
    expect(micProblem(perms('granted', 'USB'), 'win32')).toBeNull()
  })
})
