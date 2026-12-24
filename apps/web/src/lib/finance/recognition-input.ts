import { ValidationError } from '@/lib/db/errors'

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new ValidationError('Некорректные данные финансовой операции.')
  }
  return value as Record<string, unknown>
}

function rejectUnknown(body: Record<string, unknown>, allowed: string[]) {
  if (Object.keys(body).some(k => !allowed.includes(k))) {
    throw new ValidationError('Некорректный состав полей финансовой операции.')
  }
}

/** Positive integer kopecks accepted as JSON number or decimal digit string. No float rounding. */
export function parsePositiveKopecks(value: unknown, label = 'Сумма'): bigint {
  let text: string
  if (typeof value === 'bigint') {
    if (value <= 0n) throw new ValidationError(`${label} должна быть положительной.`)
    return value
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new ValidationError(`${label} должна быть целым положительным числом копеек.`)
    text = String(value)
  } else if (typeof value === 'string' && /^[1-9]\d*$/.test(value)) {
    text = value
  } else {
    throw new ValidationError(`${label} должна быть целым положительным числом копеек.`)
  }
  const amount = BigInt(text)
  if (amount <= 0n) throw new ValidationError(`${label} должна быть положительной.`)
  return amount
}

export function parseObligationInput(value: unknown) {
  const b = object(value)
  rejectUnknown(b, ['code', 'title', 'amountKopecks'])
  const code = typeof b.code === 'string' ? b.code.trim() : ''
  if (!code || code.length > 64 || /[\u0000-\u001f]/.test(code)) {
    throw new ValidationError('Укажите код обязательства (до 64 символов).')
  }
  if (b.title !== undefined && b.title !== null && (typeof b.title !== 'string' || b.title.trim().length > 200)) {
    throw new ValidationError('Название обязательства должно быть строкой до 200 символов.')
  }
  return {
    code,
    title: typeof b.title === 'string' ? b.title.trim() || null : null,
    amountKopecks: parsePositiveKopecks(b.amountKopecks, 'Сумма обязательства'),
  }
}

export function parseAllocationInput(value: unknown) {
  const b = object(value)
  rejectUnknown(b, ['acceptanceActId', 'obligationId', 'amountKopecks', 'scopeDescription'])
  const acceptanceActId = typeof b.acceptanceActId === 'string' ? b.acceptanceActId.trim() : ''
  const obligationId = typeof b.obligationId === 'string' ? b.obligationId.trim() : ''
  if (!acceptanceActId || acceptanceActId.length > 128) throw new ValidationError('Укажите акт приёмки.')
  if (!obligationId || obligationId.length > 128) throw new ValidationError('Укажите договорное обязательство.')
  if (b.scopeDescription !== undefined && b.scopeDescription !== null && (typeof b.scopeDescription !== 'string' || b.scopeDescription.trim().length > 500)) {
    throw new ValidationError('Описание распределения должно быть строкой до 500 символов.')
  }
  return {
    acceptanceActId,
    obligationId,
    amountKopecks: parsePositiveKopecks(b.amountKopecks, 'Сумма распределения'),
    scopeDescription: typeof b.scopeDescription === 'string' ? b.scopeDescription.trim() || null : null,
  }
}

export function parseReversalInput(value: unknown) {
  const b = object(value)
  rejectUnknown(b, ['reasonCode', 'businessDate'])
  const reasonCode = typeof b.reasonCode === 'string' ? b.reasonCode.trim() : ''
  if (!reasonCode || reasonCode.length > 100 || /[\u0000-\u001f]/.test(reasonCode)) {
    throw new ValidationError('Укажите причину сторнирования (до 100 символов).')
  }
  return {
    reasonCode,
    businessDate: b.businessDate === undefined ? undefined : b.businessDate,
  }
}

export const FINANCE_COST_CLASSES = [
  'MATERIALS', 'DELIVERY', 'INSTALLATION', 'DESIGNER_BONUS', 'DIRECT_LABOR',
  'CLAIM_MATERIAL', 'CLAIM_WORK', 'WARRANTY', 'SCRAP', 'OTHER_APPROVED',
] as const

export const FINANCE_COST_SOURCE_TYPES = [
  'MATERIAL_CONSUMPTION', 'DELIVERY_PERFORMED', 'INSTALLATION_PERFORMED',
  'DESIGNER_BONUS_EARNED', 'DIRECT_LABOR_TIME', 'CLAIM_COST', 'SCRAP', 'OTHER_APPROVED',
] as const

export function parseCostInput(value: unknown) {
  const b = object(value)
  rejectUnknown(b, ['allocationId', 'costClass', 'sourceType', 'sourceId', 'sourceRevision', 'amountKopecks', 'businessDate'])
  const allocationId = typeof b.allocationId === 'string' ? b.allocationId.trim() : ''
  if (!allocationId || allocationId.length > 128) throw new ValidationError('Укажите распределение затрат по акту.')
  if (!FINANCE_COST_CLASSES.includes(b.costClass as typeof FINANCE_COST_CLASSES[number])) {
    throw new ValidationError('Некорректный класс затрат.')
  }
  if (!FINANCE_COST_SOURCE_TYPES.includes(b.sourceType as typeof FINANCE_COST_SOURCE_TYPES[number])) {
    throw new ValidationError('Некорректный источник затрат.')
  }
  const sourceId = typeof b.sourceId === 'string' ? b.sourceId.trim() : ''
  if (!sourceId || sourceId.length > 200) throw new ValidationError('Укажите идентификатор источника затрат (до 200 символов).')
  const sourceRevision = b.sourceRevision === undefined ? 1 : b.sourceRevision
  if (typeof sourceRevision !== 'number' || !Number.isSafeInteger(sourceRevision) || sourceRevision < 1) {
    throw new ValidationError('Версия источника затрат должна быть положительным целым числом.')
  }
  return {
    allocationId, costClass: b.costClass as typeof FINANCE_COST_CLASSES[number],
    sourceType: b.sourceType as typeof FINANCE_COST_SOURCE_TYPES[number],
    sourceId, sourceRevision,
    amountKopecks: parsePositiveKopecks(b.amountKopecks, 'Сумма затрат'),
    businessDate: b.businessDate === undefined ? undefined : b.businessDate,
  }
}

/** Idempotency-Key for financial commands: same alphabet/length as acceptance act creation. */
export function parseFinanceIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{16,128}$/.test(value)) {
    throw new ValidationError('Некорректный ключ идемпотентности.')
  }
  return value
}
