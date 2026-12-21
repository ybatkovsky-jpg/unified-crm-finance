import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError } from './errors'

export async function lockGraphActivity(tx: Prisma.TransactionClient, versionId: string) {
  const [activity] = await tx.$queryRaw<{ pausedAt: Date | null; resumedAt: Date | null }[]>`
    SELECT d."pausedAt", d."resumedAt" FROM "OrgProcessGraphDraft" d
    JOIN "OrgProcessGraphVersion" v ON v."draftId" = d.id
    WHERE v.id = ${versionId} FOR SHARE OF d`
  if (!activity) throw new NotFoundError('Версия недоступна')
  return activity
}

export function setGraphPaused(id: string, expectedUpdatedAt: string, paused: boolean, actorId: string) {
  return prisma.$transaction(
    async (tx) => {
      await tx.$queryRaw`SELECT id FROM "OrgProcessGraphDraft" WHERE id=${id} FOR UPDATE`
      const draft = await tx.orgProcessGraphDraft.findUnique({
        where: { id },
        select: { pausedAt: true, updatedAt: true, _count: { select: { versions: true } } },
      })
      if (!draft) throw new NotFoundError('Схема не найдена')
      if (!draft._count.versions) throw new ConflictError('Сначала опубликуйте схему')
      if (draft.updatedAt.toISOString() !== expectedUpdatedAt)
        throw new ConflictError('Схема изменена. Обновите страницу.')
      if (Boolean(draft.pausedAt) === paused) return { pausedAt: draft.pausedAt, updatedAt: draft.updatedAt }
      const now = new Date()
      const result = await tx.orgProcessGraphDraft.update({
        where: { id },
        data: paused ? { pausedAt: now } : { pausedAt: null, resumedAt: now },
        select: { pausedAt: true, updatedAt: true },
      })
      await tx.auditLog.create({
        data: {
          id: randomUUID(),
          userId: actorId,
          entityType: 'OrgProcessGraphDraft',
          entityId: id,
          action: paused ? 'pause' : 'resume',
        },
      })
      return result
    },
    { isolationLevel: 'ReadCommitted' },
  )
}
