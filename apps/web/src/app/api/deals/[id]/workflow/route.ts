import { NextResponse } from 'next/server'
import { isAdminOrDirector, requireSectionWrite } from '@/lib/auth/permissions'
import { getSession } from '@/lib/auth/session'
import { syncDealWorkflow } from '@/lib/db/deal-workflow'
import { prisma } from '@/lib/db/prisma'

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
  const denied = requireSectionWrite(session, 'crm')
  if (denied) return denied
  const { id } = await params
  try {
    const deal = await prisma.deal.findFirst({ where: { id, deletedAt: null }, select: { managerId: true } })
    if (!deal) return NextResponse.json({ error: 'Not found', message: 'Сделка не найдена.' }, { status: 404 })
    if (!isAdminOrDirector(session) && deal.managerId !== session.id) {
      return NextResponse.json({ error: 'Forbidden', message: 'Недостаточно прав для просмотра задач сделки.' }, { status: 403 })
    }
    return NextResponse.json({ data: await syncDealWorkflow({ dealId: id }, session.id) })
  } catch (error) {
    console.error('Failed to sync deal workflow', { id, error })
    return NextResponse.json({ error: 'Workflow unavailable', message: 'Не удалось определить следующие шаги.' }, { status: 500 })
  }
}
