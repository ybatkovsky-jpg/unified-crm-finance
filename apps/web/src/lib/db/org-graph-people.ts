import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { workDay } from '../org/cover'
import type { GraphFunction } from '../org/graph-participants'
import type { ProcessGraph } from '../org/process-graph'

export async function graphFunctions(): Promise<GraphFunction[]> {
  const day = workDay(new Date())
  const rows = await prisma.orgFunction.findMany({
    where: { deletedAt: null },
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      FunctionAssignment: {
        where: { User: { isActive: true, deletedAt: null } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: {
          role: true,
          userId: true,
          User: { select: { name: true } },
          covers: {
            where: {
              cancelledAt: null,
              startsOn: { lte: day },
              endsOn: { gte: day },
              substitute: { isActive: true, deletedAt: null },
            },
            orderBy: { startsOn: 'desc' },
            take: 1,
            select: { substituteId: true, substitute: { select: { name: true } } },
          },
        },
      },
    },
  })
  return rows.map((f) => ({
    id: f.id,
    name: f.name,
    members: f.FunctionAssignment.map((m) => ({
      role: m.role,
      userId: m.userId,
      name: m.User.name,
      substituteId: m.covers[0]?.substituteId,
      substituteName: m.covers[0]?.substitute.name,
    })),
  }))
}

export async function validateGraphPeople(tx: Prisma.TransactionClient, graph: ProcessGraph) {
  const required = graph.nodes.flatMap((n) =>
    n.kind !== 'task'
      ? []
      : [
          ...(n.recipientUserId
            ? [
                {
                  functionId: n.functionId!,
                  role: n.recipient ?? 'responsible',
                  userId: n.recipientUserId,
                  title: n.title,
                },
              ]
            : []),
          ...(n.reviewerUserId
            ? [{ functionId: n.functionId!, role: 'head', userId: n.reviewerUserId, title: n.title }]
            : []),
        ],
  )
  if (!required.length) return
  const members = await tx.functionAssignment.findMany({
    where: {
      User: { isActive: true, deletedAt: null },
      OR: required.map(({ functionId, role, userId }) => ({ functionId, role, userId })),
    },
    select: { functionId: true, role: true, userId: true },
  })
  for (const p of required) {
    if (!members.some((m) => m.functionId === p.functionId && m.role === p.role && m.userId === p.userId))
      throw Error(
        'В поручении «' +
          p.title +
          '» выбран сотрудник, который больше не занимает эту роль. Обновите список и проверьте назначение.',
      )
  }
}
