import { NextResponse } from 'next/server'
import { getProjectManagerId, projects } from '@/lib/db/projects'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector } from '@/lib/auth/permissions'
import { hasSection } from '@/lib/auth/roles'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const { id } = await params
    if (!hasSection(actor.roleCodes, 'projects') ||
        (!isAdminOrDirector(actor) && await getProjectManagerId(id) !== actor.id)) {
      return NextResponse.json({ error: 'Forbidden', message: 'Операция доступна менеджеру заказа или руководителю.' }, { status: 403 })
    }
    return NextResponse.json({ data: await projects.getClosureReadiness(id) })
  } catch (error) {
    return mapErrorToResponse(error, 'get closure readiness')
  }
}
