import { ValidationError } from '@/lib/db/errors'

const day = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Moscow' })

// Database DATE columns represent whole Moscow business days, inclusive.
export function workDay(date: Date) {
  return new Date(day.format(date) + 'T00:00:00Z')
}

export function parsePeriod(from: unknown, to: unknown, now = new Date()) {
  function parse(value: unknown) {
    if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const d = new Date(value)
      if (Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === value) return d
    }
    throw new ValidationError('Укажите корректные даты замещения')
  }
  const startsOn = parse(from), endsOn = parse(to)
  if (startsOn < workDay(now) || endsOn < startsOn) {
    throw new ValidationError('Начало должно быть не раньше сегодня, окончание — не раньше начала')
  }
  return { startsOn, endsOn }
}

export function coveredUser(base: string | null, covers: {
  startsOn: Date; endsOn: Date; substituteId: string
}[], date: Date) {
  if (!covers.length) return base
  const at = workDay(date)
  return covers.find(c => c.startsOn <= at && at <= c.endsOn)?.substituteId ?? base
}
