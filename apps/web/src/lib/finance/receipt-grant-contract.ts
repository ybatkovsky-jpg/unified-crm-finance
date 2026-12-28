import { createHash } from 'node:crypto'

export type CanonicalValue = null | boolean | string | number | CanonicalValue[] | { [key: string]: CanonicalValue }

export type ReceiptEndpoint =
  | 'project-payment.record'
  | 'bank.confirm-receipt'
  | 'client-refund.advance'
  | 'client-refund.credit'
  | 'project-payment.delete'

export interface ReceiptOperation {
  endpoint: ReceiptEndpoint
  projectId: string
  commandKey: string
  details: { [key: string]: CanonicalValue }
}

const endpoints: readonly ReceiptEndpoint[] = [
  'project-payment.record', 'bank.confirm-receipt', 'client-refund.advance', 'client-refund.credit', 'project-payment.delete',
]

const isText = (value: CanonicalValue | undefined): value is string => typeof value === 'string' && value.length > 0
const isNullableText = (value: CanonicalValue | undefined) => value === null || typeof value === 'string'
const isAmount = (value: CanonicalValue | undefined): value is string =>
  typeof value === 'string' && /^(0|[1-9][0-9]{0,14})$/.test(value)

function assertFields(details: Record<string, CanonicalValue>, keys: string[]) {
  if (Object.keys(details).sort().join(',') !== [...keys].sort().join(',')) throw new Error('OPERATION_INVALID_FIELDS')
}

function allocationTotal(value: CanonicalValue | undefined): bigint {
  if (!Array.isArray(value)) throw new Error('OPERATION_INVALID_ALLOCATIONS')
  let total = 0n
  const stages = new Set<string>()
  for (const item of value) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('OPERATION_INVALID_ALLOCATIONS')
    assertFields(item, ['stageId', 'amountKopecks'])
    if (!isText(item.stageId) || !isAmount(item.amountKopecks) || BigInt(item.amountKopecks) <= 0n || stages.has(item.stageId)) {
      throw new Error('OPERATION_INVALID_ALLOCATIONS')
    }
    stages.add(item.stageId)
    total += BigInt(item.amountKopecks)
  }
  return total
}

function assertDetails(operation: ReceiptOperation) {
  const details = operation.details
  if (operation.endpoint === 'project-payment.delete') {
    assertFields(details, ['stageId'])
    if (!isText(details.stageId)) throw new Error('OPERATION_INVALID_FIELDS')
    return
  }
  if (!isAmount(details.amountKopecks) || BigInt(details.amountKopecks) <= 0n) throw new Error('OPERATION_INVALID_AMOUNT')
  switch (operation.endpoint) {
    case 'project-payment.record':
      assertFields(details, ['stageId', 'amountKopecks', 'paymentMethod', 'transactionDate', 'description', 'idempotencyKeyProvided'])
      if (!isText(details.stageId) || !isNullableText(details.paymentMethod) ||
          !isNullableText(details.transactionDate) || !isNullableText(details.description) ||
          typeof details.idempotencyKeyProvided !== 'boolean') throw new Error('OPERATION_INVALID_FIELDS')
      return
    case 'bank.confirm-receipt':
      assertFields(details, ['bankTransactionId', 'stageId', 'amountKopecks', 'transactionDate'])
      if (!isText(details.bankTransactionId) || !isText(details.stageId) || !isText(details.transactionDate)) throw new Error('OPERATION_INVALID_FIELDS')
      return
    case 'client-refund.credit':
      assertFields(details, ['approvalId', 'creditId', 'amountKopecks', 'description'])
      if (!isText(details.approvalId) || !isText(details.creditId) || !isNullableText(details.description)) throw new Error('OPERATION_INVALID_FIELDS')
      return
    case 'client-refund.advance': {
      assertFields(details, ['approvalId', 'creditId', 'amountKopecks', 'creditRefundKopecks', 'releases', 'directRefunds', 'description'])
      if (!isText(details.approvalId) || !isAmount(details.creditRefundKopecks) || !isNullableText(details.description)) throw new Error('OPERATION_INVALID_FIELDS')
      const creditAmount = BigInt(details.creditRefundKopecks)
      const releases = allocationTotal(details.releases)
      const direct = allocationTotal(details.directRefunds)
      if ((creditAmount > 0n ? !isText(details.creditId) : details.creditId !== null) ||
          releases > creditAmount || creditAmount + direct !== BigInt(details.amountKopecks)) {
        throw new Error('OPERATION_INVALID_ALLOCATIONS')
      }
    }
  }
}

/** JSON with sorted object keys, preserved array order and exact integer numbers only. */
export function canonicalJson(value: CanonicalValue): string {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value)
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('OPERATION_INTEGER_REQUIRED')
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) return '[' + Array.from(value, canonicalJson).join(',') + ']'
  if (!value || typeof value !== 'object' ||
      (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
    throw new Error('OPERATION_INVALID_VALUE')
  }
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}'
}

export function canonicalReceiptOperation(operation: ReceiptOperation): string {
  if (!operation || !endpoints.includes(operation.endpoint) ||
      typeof operation.projectId !== 'string' || !operation.projectId ||
      typeof operation.commandKey !== 'string' || !operation.commandKey ||
      !operation.details || Array.isArray(operation.details) || typeof operation.details !== 'object' ||
      Object.keys(operation).sort().join(',') !== 'commandKey,details,endpoint,projectId') {
    throw new Error('OPERATION_INVALID')
  }
  assertDetails(operation)
  return canonicalJson({
    endpoint: operation.endpoint, projectId: operation.projectId,
    commandKey: operation.commandKey, details: operation.details,
  })
}

export function receiptOperationHash(operation: ReceiptOperation): string {
  return createHash('sha256').update(canonicalReceiptOperation(operation), 'utf8').digest('hex')
}

export interface ReceiptGrantPayload {
  iss: 'crm-auth-broker'
  aud: 'finance_receipt_rpc'
  jti: string
  sub: string
  sidHash: string
  operationHash: string
  iat: number
  nbf: number
  exp: number
  keyVersion: string
}

/** Payload and HMAC are base64url strings. PostgreSQL verifies the original bytes. */
export interface ReceiptOperationGrant { payload: string; mac: string }
