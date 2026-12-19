import { describe, expect, it } from 'vitest'
import { hasGoogleCalendarEventsScope } from '@/lib/google-calendar/config'

describe('hasGoogleCalendarEventsScope', () => {
  it('requires the calendar.events scope in the granted scope string', () => {
    expect(
      hasGoogleCalendarEventsScope(
        'openid email https://www.googleapis.com/auth/calendar.events'
      )
    ).toBe(true)
    expect(hasGoogleCalendarEventsScope('openid https://www.googleapis.com/auth/userinfo.email')).toBe(false)
    expect(hasGoogleCalendarEventsScope('https://www.googleapis.com/auth/calendar.events.readonly')).toBe(false)
    expect(hasGoogleCalendarEventsScope(null)).toBe(false)
    expect(hasGoogleCalendarEventsScope('')).toBe(false)
  })
})
