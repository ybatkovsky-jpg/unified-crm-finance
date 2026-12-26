import type { Prisma } from '@prisma/client'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance, isAdminOrDirector, requireSectionWrite } from '@/lib/auth/permissions'
import { lockFinancialClosure, lockFinancialWriter } from './financial-lock-order'

import { PostingForbidden } from './errors'

/** Recheck the route's permissions under U0/User before F3 or domain locks. */
export async function lockFinancePosting(
  tx: Prisma.TransactionClient, actorId: string | null | undefined,
  operation: 'posting' | 'period' | 'plan' | 'delete-plan' = 'posting',
) {
  if (!actorId) throw new PostingForbidden('Не указан исполнитель финансовой операции.')
  const fresh = await lockFreshActorForUpdate(tx, actorId)
  const section = operation === 'posting' ? 'finance' : 'accounting'
  if (!fresh || !canRecordFinance(fresh) || requireSectionWrite(fresh, section) ||
      (operation === 'delete-plan' && !isAdminOrDirector(fresh))) {
    throw new PostingForbidden('Нет прав на проведение финансовой операции.')
  }
  if (operation === 'period') await lockFinancialClosure(tx)
  else await lockFinancialWriter(tx)
  return fresh
}
