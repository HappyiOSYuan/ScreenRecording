import { describe, expect, it } from 'vitest'
import { formatDuration } from './time'

describe('formatDuration', () => {
  it('formats minutes and seconds', () => {
    expect(formatDuration(65.4)).toBe('01:05')
    expect(formatDuration(0)).toBe('00:00')
  })
  it('formats hours', () => {
    expect(formatDuration(3725)).toBe('1:02:05')
  })
  it('returns 00:00 for negative and NaN', () => {
    expect(formatDuration(-1)).toBe('00:00')
    expect(formatDuration(NaN)).toBe('00:00')
    expect(formatDuration(Infinity)).toBe('00:00')
  })
})
