import { ValidationError } from './errors'

/** Calendar dates are stored at UTC midnight; never accept offset timestamps. */
export function parseProductionCalendarDate(value: unknown): Date | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ValidationError('Укажите корректную дату в формате ГГГГ-ММ-ДД.')
  }
  const date = new Date(value + 'T00:00:00.000Z')
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new ValidationError('Укажите корректную дату в формате ГГГГ-ММ-ДД.')
  }
  return date
}
