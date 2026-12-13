import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canViewAllProjects, hasSection } from '@/lib/auth/roles'
import { getOrderFinances } from '@/lib/db/order-finances'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const session = await getSession()
    if (!session) {
      return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    }
    if (!hasSection(session.roleCodes, 'finance')) {
      return NextResponse.json({ error: 'Forbidden', message: 'Финансы заказа вам недоступны.' }, { status: 403 })
    }

    const { id } = await params
    const summary = await getOrderFinances(id)
    if (!summary) {
      return NextResponse.json({ error: 'Not found', message: 'Заказ не найден.' }, { status: 404 })
    }
    if (!canViewAllProjects(session.roleCodes) && summary.managerId !== session.id) {
      return NextResponse.json({ error: 'Forbidden', message: 'Финансы этого заказа вам недоступны.' }, { status: 403 })
    }

    return NextResponse.json({ data: summary.data })
  } catch (error) {
    return mapErrorToResponse(error, 'load order finances')
  }
}
