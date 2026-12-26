import type { Prisma } from '@prisma/client'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance, requireSectionWrite } from '@/lib/auth/permissions'
import { lockFinancialClosure, lockFinancialWriter } from './financial-lock-order'

import { PostingForbidden } from './errors'

/** Recheck the route's permissions under U0/User before F3 or domain locks. */
export async function lockFinancePosting(tx: Prisma.TransactionClient, actorId: string, section: 'finance' | 'accounting' = 'finance') {
  const fresh = await lockFreshActorForUpdate(tx, actorId)
  if (!fresh || !canRecordFinance(fresh) || requireSectionWrite(fresh, section)) {
    throw new PostingForbidden('Нет прав на проведение финансовой операции.')
  }
  if (section === 'accounting') await lockFinancialClosure(tx)
  else await lockFinancialWriter(tx)
}
