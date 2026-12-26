import type { Prisma } from '@prisma/client'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance, requireSectionWrite } from '@/lib/auth/permissions'
import { lockFinancialWriter } from './financial-lock-order'

export class PostingForbidden extends Error {
  readonly statusCode = 403
}

/** Recheck the route's permissions under U0/User before F3 or domain locks. */
export async function lockFinancePosting(tx: Prisma.TransactionClient, actorId: string) {
  const fresh = await lockFreshActorForUpdate(tx, actorId)
  if (!fresh || !canRecordFinance(fresh) || requireSectionWrite(fresh, 'finance')) {
    throw new PostingForbidden('Нет прав на проведение финансовой операции.')
  }
  await lockFinancialWriter(tx)
}
