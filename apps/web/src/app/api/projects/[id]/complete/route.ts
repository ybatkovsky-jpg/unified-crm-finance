import { NextResponse } from 'next/server'
import { getProjectManagerId, projects } from '@/lib/db/projects'
import { getSession } from '@/lib/auth/session'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { isAdminOrDirector } from '@/lib/auth/permissions'
import { hasSection } from '@/lib/auth/roles'
import { logisticsError } from '@/lib/db/logistics-access'

export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const { id } = await params
    if (!hasSection(actor.roleCodes, 'projects') ||
        (!isAdminOrDirector(actor) && await getProjectManagerId(id) !== actor.id)) {
      return NextResponse.json({ error: 'Forbidden', message: 'Операция доступна менеджеру заказа или руководителю.' }, { status: 403 })
    }
    const data = await projects.completeWithCascade(id, actor)
    await syncDealWorkflowAfterChange({ projectId: id }, actor.id)
    return NextResponse.json({ data })
  } catch (error) {
    return logisticsError(error, 'complete project')
  }
}
