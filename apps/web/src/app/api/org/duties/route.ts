import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector, requireSectionAccess, requireSectionWrite } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { duties, changeDuties } from '@/lib/db/duties'

function denied() {
  return NextResponse.json({ error: 'Forbidden', message: 'Управление доступно директору и администратору' }, { status: 403 })
}

export async function GET(request: Request) {
  try {
    const session = await getSession()
    const blocked = requireSectionAccess(session, 'org')
    if (blocked || !session) return blocked ?? denied()
    const manage = new URL(request.url).searchParams.get('manage') === '1'
    const canManage = isAdminOrDirector(session)
    if (manage && !canManage) return denied()
    const data = await duties(session.id, session.roleCodes, manage)
    return NextResponse.json({ ...data, canManage }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return mapErrorToResponse(error, 'load function duties')
  }
}

export async function POST(request: Request) {
  try {
    const session = await getSession()
    const blocked = requireSectionWrite(session, 'org')
    if (blocked) return blocked
    if (!session || !isAdminOrDirector(session)) return denied()
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Некорректный запрос' }, { status: 400 })
    }
    await changeDuties(session.id, body)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return mapErrorToResponse(error, 'update function duties')
  }
}
