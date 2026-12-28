import type { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { prisma } from './prisma'
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor'
import { canRecordFinance, requireSectionWrite } from '@/lib/auth/permissions'
import { lockFinancialWriter } from './financial-lock-order'
import { PostingForbidden } from './errors'
import { actProjectScope } from './acceptance-act-access'
import { tryEarnDesignerBonusInTx } from './designer-bonus'

export type DesignerBonusOutboxPayload = { projectId: string; actorId: string; qualifiedAt: string }
export const DESIGNER_BONUS_RECONCILE_TOPIC = 'DESIGNER_BONUS_RECONCILE'

/** Inserted inside the original sign/payment transaction; survives process failure after COMMIT. */
export async function enqueueDesignerBonusReconcile(tx: Prisma.TransactionClient, args: {
  projectId: string; actorId: string; eventKey: string; qualifiedAt: Date
}): Promise<boolean> {
  const bonus = await tx.designerBonus.findUnique({ where: { projectId: args.projectId }, select: { status: true } })
  if (!bonus || bonus.status !== 'pending') return false
  const dedupeKey = `designer-bonus-reconcile:${args.eventKey}`
  if (await tx.financeOutbox.findUnique({ where: { dedupeKey }, select: { id: true } })) return false
  const payload: DesignerBonusOutboxPayload = { projectId: args.projectId, actorId: args.actorId, qualifiedAt: args.qualifiedAt.toISOString() }
  await tx.financeOutbox.create({
    // OBS-01: newly enqueued work is immediately due. Using the JS-qualifiedAt timestamp (millisecond
    // precision) instead of the DB microsecond default avoids a boundary where the fast-path drain
    // compares an app-clock new Date() against a slightly later DB default and silently skips the item.
    data: { id: randomUUID(), topic: DESIGNER_BONUS_RECONCILE_TOPIC, dedupeKey, payload, availableAt: args.qualifiedAt },
  })
  return true
}

async function processOne(id: string): Promise<boolean> {
  try {
    return await prisma.$transaction(async extended => {
      const tx = extended as unknown as Prisma.TransactionClient
      // Discover the actor without taking a domain lock. Revalidate the payload after locking.
      const candidate = await tx.financeOutbox.findUnique({ where: { id }, select: { payload: true, status: true, topic: true } })
      if (!candidate || candidate.status !== 'PENDING' || candidate.topic !== DESIGNER_BONUS_RECONCILE_TOPIC) return false
      const expected = candidate.payload as unknown as DesignerBonusOutboxPayload
      if (!expected?.actorId || !expected?.projectId) throw new Error('Invalid designer-bonus outbox payload')
      const fresh = await lockFreshActorForUpdate(tx, expected.actorId)
      if (!fresh) throw new PostingForbidden('Нет прав на проведение финансовой операции.')
      await lockFinancialWriter(tx)
      await tx.$queryRaw`SELECT id FROM "FinanceOutbox" WHERE id=${id} FOR UPDATE`
      const item = await tx.financeOutbox.findUnique({ where: { id } })
      if (!item || item.status !== 'PENDING' || item.topic !== DESIGNER_BONUS_RECONCILE_TOPIC || item.availableAt > new Date()) return false
      const payload = item.payload as unknown as DesignerBonusOutboxPayload
      if (payload?.projectId !== expected.projectId || payload?.actorId !== expected.actorId) throw new Error('Invalid designer-bonus outbox payload')
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${payload.projectId} FOR UPDATE`
      if (!canRecordFinance(fresh) || requireSectionWrite(fresh, 'finance')) {
        // An authorized operational signer may establish an earned bonus.
        // Verify the originating signed act and the current project scope.
        const signPrefix = 'designer-bonus-reconcile:acceptance-sign:'
        const actId = item.dedupeKey.startsWith(signPrefix) ? item.dedupeKey.slice(signPrefix.length) : ''
        if (!actId || requireSectionWrite(fresh, 'projects') || !await tx.acceptanceAct.findFirst({
          where: { id: actId, projectId: payload.projectId, signedById: fresh.id, status: 'signed',
            Project: actProjectScope(fresh, 'sign') }, select: { id: true },
        })) throw new PostingForbidden('Нет прав на проведение финансовой операции.')
      }
      await tryEarnDesignerBonusInTx(tx, payload.projectId, payload.actorId)
      await tx.financeOutbox.update({
        where: { id }, data: { status: 'PROCESSED', processedAt: new Date(), attempts: { increment: 1 }, lastError: null },
      })
      return true
    }, { isolationLevel: 'ReadCommitted' })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await prisma.financeOutbox.updateMany({
      where: { id, status: 'PENDING' }, data: { attempts: { increment: 1 }, lastError: message.slice(0, 1000), availableAt: new Date(Date.now() + 1000) },
    }).catch(() => undefined)
    console.error('[finance] designer bonus outbox item failed', { id, message: message.slice(0, 500) })
    return false
  }
}

/** Fast path after COMMIT and retry entrypoint for a scheduled/CLI drain. */
export async function processPendingFinanceOutbox(limit = 100) {
  const items = await prisma.financeOutbox.findMany({
    where: { topic: DESIGNER_BONUS_RECONCILE_TOPIC, status: 'PENDING', availableAt: { lte: new Date() } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: limit, select: { id: true },
  })
  let processed = 0
  for (const item of items) if (await processOne(item.id)) processed++
  return { found: items.length, processed }
}

/** OUT-04: never let delivery/outbox failure change the already-committed business operation outcome. */
export async function processPendingFinanceOutboxAfterCommit(limit = 100) {
  try {
    return await processPendingFinanceOutbox(limit)
  } catch (error) {
    console.error('[finance] outbox fast-path drain failed after commit', error)
    return { found: 0, processed: 0 }
  }
}
