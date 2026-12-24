import { ValidationError } from '@/lib/db/errors'

const VLADIVOSTOK_OFFSET_MS = 10 * 60 * 60 * 1000

export type BusinessPeriod = {
  businessDate: Date
  periodKey: string
}

/** Calendar date and posting period in Asia/Vladivostok (fixed UTC+10, no DST). */
export function vladivostokBusinessPeriod(instant: Date): BusinessPeriod {
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) {
    throw new ValidationError('Некорректная дата операции.')
  }
  const local = new Date(instant.getTime() + VLADIVOSTOK_OFFSET_MS)
  const year = local.getUTCFullYear()
  const month = local.getUTCMonth() + 1
  const day = local.getUTCDate()
  const mm = String(month).padStart(2, '0')
  return {
    businessDate: new Date(Date.UTC(year, month - 1, day)),
    periodKey: `${year}-${mm}`,
  }
}

/** Parse optional explicit YYYY-MM-DD business date; otherwise use the instant's Vladivostok date. */
export function resolveBusinessPeriod(value: unknown, instant: Date): BusinessPeriod {
  if (value === undefined || value === null) return vladivostokBusinessPeriod(instant)
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError('Дата операции должна быть в формате ГГГГ-ММ-ДД.')
  }
  const [y, m, d] = value.split('-').map(Number)
  const businessDate = new Date(Date.UTC(y, m - 1, d))
  if (
    y < 2000 || y > 9999 ||
    businessDate.getUTCFullYear() !== y ||
    businessDate.getUTCMonth() !== m - 1 ||
    businessDate.getUTCDate() !== d
  ) {
    throw new ValidationError('Некорректная дата операции.')
  }
  return { businessDate, periodKey: `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}` }
}
