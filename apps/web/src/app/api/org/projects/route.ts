import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess, requireSectionWrite, isAdminOrDirector } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { orgProjects } from '@/lib/db/org-projects'
import { scheduleCalendarReconcileForUsers } from '@/lib/google-calendar/schedule'

async function handle(request: Request) {
  try {
    const session = await getSession()
    if (!session)
      return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему' }, { status: 401 })
    const check = request.method === 'GET' ? requireSectionAccess : requireSectionWrite
    const denied = check(session, 'org') || check(session, 'tasks')
    if (denied) return denied
    if (request.method === 'GET') return NextResponse.json(await orgProjects.list(session))
    const body = await request.json().catch(() => null)
    if (request.method === 'POST') {
      if (!isAdminOrDirector(session))
        return NextResponse.json(
          { error: 'Forbidden', message: 'Создавать проекты может руководитель компании или администратор' },
          { status: 403 },
        )
      if (body?.action === 'saveTemplate' || body?.action === 'archiveTemplate')
        return NextResponse.json(await orgProjects.template(session, body))
      const { id, assignees } = await orgProjects.create(session, body)
      scheduleCalendarReconcileForUsers(assignees)
      return NextResponse.json({ id }, { status: 201 })
    }
    if (body?.relation === 'dependency') return NextResponse.json(await orgProjects.dependency(session, body))
    if (body?.action === 'add' || body?.action === 'remove') return NextResponse.json(await orgProjects.subtask(session, body))
    const task = await orgProjects.move(session, body)
    scheduleCalendarReconcileForUsers([task.assigneeId])
    return NextResponse.json({ id: task.id })
  } catch (error) {
    return mapErrorToResponse(error, 'org project')
  }
}
export { handle as GET, handle as POST, handle as PATCH }
