import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { getReconciliation } from '@/lib/db/finance-reconciliation'
import { ValidationError } from '@/lib/db/errors'

/** FIN-C.6.2 read-only financial reconciliation; never writes, never fixes historical data. */
export async function GET(request: NextRequest) {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'finance')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const sp = request.nextUrl.searchParams
    const projectId = sp.get('projectId')?.trim() || undefined
    const period = sp.get('period')?.trim() || null
    const asOf = sp.get('asOf')?.trim() || null
    const codesRaw = sp.get('codes')?.trim()
    let codes: string[] | undefined
    if (codesRaw) {
      codes = codesRaw.split(',').map(x => x.trim()).filter(Boolean)
      if (!codes.length || codes.length > 12 || codes.some(c => !/^INV-(0[1-9]|10)$/.test(c))) return NextResponse.json({ error: 'Validation failed', message: 'Некорректный список кодов INV-01…INV-10.' }, { status: 400 })
    }
    if (period && !/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) return NextResponse.json({ error: 'Validation failed', message: 'Период должен быть в формате ГГГГ-ММ.' }, { status: 400 })
    if (asOf && !/^\d{4}-\d{2}-\d{2}$/.test(asOf)) return NextResponse.json({ error: 'Validation failed', message: 'asOf должен быть в формате ГГГГ-ММ-ДД.' }, { status: 400 })
    const limitRaw = sp.get('limit'), offsetRaw = sp.get('offset')
    const limit = limitRaw == null ? 100 : Number(limitRaw), offset = offsetRaw == null ? 0 : Number(offsetRaw)
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) return NextResponse.json({ error: 'Validation failed', message: 'limit: целое 1…200.' }, { status: 400 })
    if (!Number.isInteger(offset) || offset < 0) return NextResponse.json({ error: 'Validation failed', message: 'offset: целое ≥0.' }, { status: 400 })
    if (!projectId && !canViewAllProjects(session.roleCodes)) return NextResponse.json({ error: 'Validation failed', message: 'Для пользователя с ограниченной областью проектов укажите projectId.' }, { status: 400 })
    const data = await getReconciliation({ projectId, managerId: canViewAllProjects(session.roleCodes) ? undefined : session.id, period, asOf, codes, limit, offset })
    if (!data) return NextResponse.json({ error: 'Not found', message: 'Проект не найден.' }, { status: 404 })
    return NextResponse.json({ data }, { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof ValidationError) return NextResponse.json({ error: 'Validation failed', message: error.message }, { status: 400 })
    console.error('Failed to run finance reconciliation:', error instanceof Error ? error.message : 'unknown')
    return NextResponse.json({ error: 'Failed', message: 'Внутренняя ошибка сверки.' }, { status: 500 })
  }
}
