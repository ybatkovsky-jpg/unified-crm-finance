import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector, requireSectionAccess, requireSectionWrite } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { previewReassignment, applyReassignment } from '@/lib/db/org-reassignment'
import { scheduleCalendarReconcileForUsers } from '@/lib/google-calendar/schedule'

async function handle(request?: Request) {
  try {
    const session = await getSession()
    for (const section of ['org', 'tasks'] as const) {
      const denied = request ? requireSectionWrite(session, section) : requireSectionAccess(session, section)
      if (denied) return denied
    }
    if (!session || !isAdminOrDirector(session)) {
      return NextResponse.json({ error: 'Forbidden', message: 'Нужны права директора или администратора' }, { status: 403 })
    }
    if (!request) {
      return NextResponse.json({ data: await previewReassignment() }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    const body = await request.json().catch(() => null)
    const result = await applyReassignment(session.id, body?.selected)
    scheduleCalendarReconcileForUsers(result.users)
    return NextResponse.json({ count: result.count })
  } catch (error) {
    if ((error as { code?: string })?.code === 'P2034') {
      return NextResponse.json({ error: 'Conflict', message: 'Назначения изменились. Обновите список.' }, { status: 409 })
    }
    return mapErrorToResponse(error, 'org reassignment')
  }
}

export function GET() { return handle() }
export function POST(request: Request) { return handle(request) }
