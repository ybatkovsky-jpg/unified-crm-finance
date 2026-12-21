import { prisma } from './prisma'
import { launchGraphTx, wakeGraph } from './org-graph-runtime'
import type { Prisma } from '@prisma/client'
export async function tick(now = new Date()) {
  const waiting = await prisma.orgProcessGraphRun.findMany({
    where: { status: 'active', wakeAt: { lte: now } },
    select: { id: true },
    orderBy: { wakeAt: 'asc' },
    take: 100,
  })
  for (const run of waiting) await wakeGraph(run.id, now)
  const rules = await prisma.orgProcessGraphTrigger.findMany({
    where: { enabled: true, stageId: null, version: { draft: { pausedAt: null } }, nextAt: { lte: now } },
    take: 100,
    orderBy: { nextAt: 'asc' },
  })
  for (const rule of rules) {
    await prisma.$transaction(
      async (extended) => {
        const tx = extended as unknown as Prisma.TransactionClient
        await tx.$queryRaw`SELECT id FROM "OrgProcessGraphTrigger" WHERE id=${rule.id} FOR UPDATE`
        const fresh = await tx.orgProcessGraphTrigger.findUnique({ where: { id: rule.id } })
        if (!fresh?.enabled || fresh.stageId || !fresh.nextAt || fresh.nextAt > now || !fresh.intervalMinutes)
          return
        const interval = fresh.intervalMinutes * 60000
        const elapsed = Math.floor((+now - +fresh.nextAt) / interval)
        const latest = new Date(+fresh.nextAt + elapsed * interval)
        await launchGraphTx(
          tx,
          fresh.versionId,
          'schedule:' + fresh.id + ':' + fresh.nextAt.toISOString(),
          fresh.actorId,
          latest,
        )
        const nextAt = new Date(+latest + interval)
        await tx.orgProcessGraphTrigger.update({ where: { id: fresh.id }, data: { nextAt } })
      },
      { isolationLevel: 'ReadCommitted' },
    )
  }
  const open = ['working', 'returned', 'review']
  const overdue = await prisma.orgProcessGraphWork.findMany({
    // Exclude previously reported items before applying the batch limit.
    where: {
      status: { in: open },
      dueDate: { lt: now },
      NOT: { journal: { array_contains: [{ action: 'overdue' }] } },
    },
    select: { id: true, runId: true },
    take: 100,
    orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
  })
  for (const item of overdue)
    await prisma.$transaction(async (extended) => {
      const tx = extended as unknown as Prisma.TransactionClient
      await tx.$queryRaw`SELECT id FROM "OrgProcessGraphRun" WHERE id=${item.runId} FOR UPDATE`
      const work = await tx.orgProcessGraphWork.findUnique({ where: { id: item.id } })
      if (!work || !open.includes(work.status) || work.dueDate >= now) return
      const journal = Array.isArray(work.journal) ? work.journal : []
      if (journal.some((e) => e && typeof e === 'object' && !Array.isArray(e) && e.action === 'overdue'))
        return
      await tx.orgProcessGraphWork.update({
        where: { id: work.id },
        data: {
          journal: [...journal, { action: 'overdue', reviewerId: work.reviewerId, at: now.toISOString() }],
        },
      })
    })
}
