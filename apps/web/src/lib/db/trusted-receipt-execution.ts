import { trustedBrokerReceiptGrant, TrustedBrokerUnavailable } from '@/lib/auth/trusted-broker-client'
import { canonicalReceiptOperation, type ReceiptOperation } from '@/lib/finance/receipt-grant-contract'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, PostingForbidden, ValidationError } from './errors'

/** Callers must never log raw Prisma errors from this path: parameters carry short-lived grants. */
export async function executeTrustedReceipt<T>(operation: ReceiptOperation, sessionToken?: string): Promise<T> {
  if (!sessionToken) throw new PostingForbidden('Для проведения операции необходима действующая сессия.')
  const grant = await trustedBrokerReceiptGrant(sessionToken, operation)
  if (!grant) throw new PostingForbidden('Недостаточно полномочий для проведения операции.')
  if (typeof grant.payload !== 'string' || typeof grant.mac !== 'string') throw new TrustedBrokerUnavailable()
  const canonical = canonicalReceiptOperation(operation)
  try {
    let rows: { result: T }[]
    switch (operation.endpoint) {
      case 'project-payment.record':
        rows = await prisma.$queryRaw<{ result: T }[]>`SELECT crm_finance_guard.post_manual_receipt(${grant.payload},${grant.mac},${canonical}) AS result`
        break
      case 'bank.confirm-receipt':
        rows = await prisma.$queryRaw<{ result: T }[]>`SELECT crm_finance_guard.post_bank_receipt(${grant.payload},${grant.mac},${canonical}) AS result`
        break
      case 'project-payment.delete':
        rows = await prisma.$queryRaw<{ result: T }[]>`SELECT crm_finance_guard.delete_empty_stage(${grant.payload},${grant.mac},${canonical}) AS result`
        break
      default:
        rows = await prisma.$queryRaw<{ result: T }[]>`SELECT crm_finance_guard.post_client_refund(${grant.payload},${grant.mac},${canonical}) AS result`
    }
    if (!rows[0]?.result) throw new TrustedBrokerUnavailable()
    return rows[0].result
  } catch (error) {
    // Whitelist only fixed error classifications. Do not retain a raw cause.
    const message = error instanceof Error ? error.message : ''
    if (/GRANT_(?:ACTOR|SESSION)_DENIED|GRANT_INVALID|GRANT_UNREGISTERED|REFUND_APPROVAL_DENIED/.test(message)) {
      throw new PostingForbidden('Полномочия или согласование операции недействительны.')
    }
    if (/RECEIPT_(?:PROJECT|CATEGORY)_MISSING|BANK_RECEIPT_MISSING|REFUND_CATEGORY_MISSING/.test(message)) {
      throw new NotFoundError('Не найден проект, платёж или необходимая категория.')
    }
    if (/RECEIPT_(?:OPERATION|COMMAND|DATE)_INVALID|RECEIPT_IDEMPOTENCY_REQUIRED|REFUND_(?:OPERATION|COMMAND)_INVALID/.test(message)) {
      throw new ValidationError('Некорректные данные финансовой операции. Проверьте сумму и ключ запроса.')
    }
    if (/GRANT_(?:EXPIRED|ALREADY_CONSUMED|OPERATION_MISMATCH|KEY_UNAVAILABLE)|RECEIPT_(?:COMMAND_CONFLICT|STAGE_MISMATCH|STAGE_BALANCE_INVALID|STAGE_HAS_HISTORY)|BANK_RECEIPT_(?:CHANGED|DUPLICATE|CONFLICT|UNAVAILABLE)|REFUND_(?:COMMAND_CONFLICT|APPROVAL_MISMATCH|CREDIT_BALANCE|STAGE_BALANCE|STAGE_INVALID)|CRM_PERIOD_CLOSED/.test(message)) {
      throw new ConflictError('Операция конфликтует с текущим состоянием финансов. Обновите данные и повторите проверку.')
    }
    throw new TrustedBrokerUnavailable()
  }
}
