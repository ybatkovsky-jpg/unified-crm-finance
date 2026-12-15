import { fromKopecks, toKopecks } from './money'
import { ValidationError } from '@/lib/db/errors'

// Decimal(15,2) storage limit, separate from the numeric JSON contract.
export const BANK_MAX_KOPECKS = 999999999999999n
export function bankStoredAmount(cents: bigint): number {
  if (cents < 0n || cents > BANK_MAX_KOPECKS) throw new ValidationError('Сумма превышает диапазон Decimal(15,2).')
  return fromKopecks(cents)
}
export function parseBankKopecks(raw: string): bigint {
  const clean = raw.replace(/[\s\u00A0]/g, '').replace(',', '.')
  const m = /^([+-]?)(\d+)(?:\.(\d{1,2}))?$/.exec(clean)
  if (!m) throw new ValidationError('Некорректная банковская сумма: требуется не более двух знаков после запятой.')
  const n = BigInt(m[2])*100n + BigInt((m[3]??'').padEnd(2,'0'))
  bankStoredAmount(n)
  return m[1]==='-' ? -n : n
}
export function bankKopecks(value: unknown): bigint {
  const n = toKopecks(value)
  bankStoredAmount(n)
  return n
}
