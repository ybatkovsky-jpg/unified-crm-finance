import { ValidationError, ConflictError } from './errors'
import { Prisma } from '@prisma/client'

export function offerInput(body: unknown, create = false): Prisma.CommercialOfferUncheckedUpdateInput {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Некорректное тело запроса.')
  const b = body as Record<string, unknown>
  const data: Prisma.CommercialOfferUncheckedUpdateInput = {}
  for (const key of Object.keys(b)) {
    if (['number','version','dealId'].includes(key)) throw new ConflictError('Номер, версия и сделка неизменяемы.')
    if (!['title','notes','amount','status','validUntil'].includes(key)) throw new ValidationError('Недопустимое поле: '+key)
  }
  if ('title' in b) {
    if (typeof b.title !== 'string' || !b.title.trim() || b.title.length > 500) throw new ValidationError('Некорректное название.')
    data.title = b.title.trim()
  } else if (create) data.title = 'Коммерческое предложение'
  if ('notes' in b) {
    if (b.notes !== null && (typeof b.notes !== 'string' || b.notes.length > 100000)) throw new ValidationError('Некорректные примечания.')
    data.notes = b.notes as string | null
  }
  if ('amount' in b) {
    if (typeof b.amount !== 'number' || !Number.isFinite(b.amount)) throw new ValidationError('Некорректная сумма.')
    const amount = new Prisma.Decimal(String(b.amount))
    if (amount.isNegative() || amount.decimalPlaces() > 2 || amount.gt('9999999999999.99')) throw new ValidationError('Некорректная сумма.')
    data.amount = amount
  } else if (create) data.amount = 0
  if ('status' in b) {
    if (typeof b.status !== 'string' || !['draft','sent','won','lost'].includes(b.status)) throw new ValidationError('Некорректный статус.')
    data.status = b.status
  } else if (create) data.status = 'draft'
  if ('validUntil' in b && b.validUntil !== null) {
    const value = b.validUntil
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) throw new ValidationError('Некорректная дата.')
    const date = new Date(value)
    const day = new Date(value.slice(0,10)+'T00:00:00Z')
    if (!Number.isFinite(date.getTime()) || !Number.isFinite(day.getTime()) || day.toISOString().slice(0,10)!==value.slice(0,10)) throw new ValidationError('Некорректная дата.')
    data.validUntil = date
  } else if (create) data.validUntil = new Date(Date.now()+30*86400000)
  else if ('validUntil' in b) data.validUntil = null
  return data
}

export function validateVersionContent(content: unknown): asserts content is string {
  if (typeof content !== 'string' || !content.trim() || content.length > 1000000) throw new ValidationError('Некорректное содержимое договора.')
}

export function mutationStatus(error: unknown): number {
  if (error instanceof ValidationError || error instanceof ConflictError) return error.statusCode
  if (error instanceof SyntaxError) return 400
  if (error && typeof error === 'object') {
    if ('statusCode' in error && error.statusCode === 404) return 404
    if ('code' in error && ['P2002','P2034','P2003'].includes(String(error.code))) return 409
    if ('code' in error && error.code === 'P2025') return 404
  }
  return 500
}
