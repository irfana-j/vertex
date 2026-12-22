import { describe, expect, it } from 'vitest'
import { computeTokenExpiryWarning } from './symphonyConnector'

const DAY_MS = 86400000

describe('computeTokenExpiryWarning', () => {
  const now = 1_700_000_000_000

  it('returns null when there is no exp claim yet (nothing fetched this session)', () => {
    expect(computeTokenExpiryWarning(undefined, now)).toBeNull()
  })

  it('returns null when expiry is further out than the warning window', () => {
    const exp = (now + 60 * DAY_MS) / 1000
    expect(computeTokenExpiryWarning(exp, now)).toBeNull()
  })

  it('returns null once the token is already past its expiry', () => {
    const exp = (now - DAY_MS) / 1000
    expect(computeTokenExpiryWarning(exp, now)).toBeNull()
  })

  it('warns once expiry falls inside the 30-day window', () => {
    const exp = (now + 10 * DAY_MS) / 1000
    const result = computeTokenExpiryWarning(exp, now)
    expect(result).not.toBeNull()
    expect(result!.daysLeft).toBe(10)
    expect(result!.expiresAt).toBe(exp * 1000)
  })

  it('warningStartAt is a fixed point derived from expiresAt, independent of "now"', () => {
    const exp = (now + 5 * DAY_MS) / 1000
    const a = computeTokenExpiryWarning(exp, now)!
    const b = computeTokenExpiryWarning(exp, now + DAY_MS)!
    expect(a.warningStartAt).toBe(b.warningStartAt)
  })
})
