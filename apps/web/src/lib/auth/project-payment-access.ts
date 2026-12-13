import { NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { requireSectionWrite } from './permissions'
import { canViewAllProjects } from './roles'
import type { SessionUser } from './session'

export async function requireProjectPaymentAccess(
  session: SessionUser | null,
  target: { projectId: string } | { paymentId: string },
) {
  const denied = requireSectionWrite(session, 'finance')
  if (denied) return denied
  if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
  const project = 'projectId' in target
    ? await prisma.project.findFirst({
        where: { id: target.projectId, deletedAt: null },
        select: { managerId: true },
      })
    : (await prisma.projectPayment.findFirst({
        where: { id: target.paymentId, Project: { deletedAt: null } },
        select: { Project: { select: { managerId: true } } },
      }))?.Project

  if (!project) return NextResponse.json({ error: 'Not found', message: 'Заказ или этап оплаты не найден.' }, { status: 404 })
  if (!canViewAllProjects(session.roleCodes) && project.managerId !== session.id) {
    return NextResponse.json({ error: 'Forbidden', message: 'Оплаты по этому заказу вам недоступны.' }, { status: 403 })
  }
  return null
}
