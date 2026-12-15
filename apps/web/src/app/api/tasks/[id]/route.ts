/**
 * PATCH /api/tasks/[id] — редактирование задачи (reassign, dueDate, status). PLAT-01.
 * Перенос даты — здесь (простой PATCH dueDate). Полный перенос с lineage — /reschedule.
 * DELETE — мягкое удаление.
 *
 * IDOR-fix: доступ по сессии — директор либо assignee/createdBy задачи.
 */

import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { dealTaskStep, manualDealSteps } from '@/lib/deal-workflow'
import { NextRequest, NextResponse } from 'next/server'
import { tasks } from '@/lib/db/tasks'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import {canEditTask,validateTaskAssignment} from '@/lib/auth/task-scope'
import {budgetId} from '@/lib/db/budget-validation'

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied=requireSectionAccess(session,'tasks');if(denied)return denied

    const { id } = await params

    // IDOR-fix: проверка владения.
    const existing = await tasks.findById(id)
    if (!existing||existing.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (!canEditTask(session,existing)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const body = await request.json()
    if(body.assigneeId!==undefined&&body.assigneeId!==existing.assigneeId){
      if(body.assigneeId!==null&&!budgetId(body.assigneeId))return NextResponse.json({error:'Validation failed'},{status:400})
      const deniedAssignment=await validateTaskAssignment(session,existing,body.assigneeId);if(deniedAssignment)return deniedAssignment
    }
    const step = dealTaskStep(id)
    if (step && body.status !== undefined && (
      !['todo', 'in_progress', 'done'].includes(body.status) ||
      (body.status === 'done' && (!manualDealSteps.has(step) || !['todo', 'in_progress'].includes(existing.status))) ||
      (existing.status === 'done' && body.status !== 'done')
    )) {
      return NextResponse.json({ error: 'Conflict', message: 'Статус этой задачи определяется этапом сделки. Откройте карточку сделки, чтобы продолжить.' }, { status: 409 })
    }

    const updateData: Record<string, unknown> = {}
    if (body.title !== undefined) updateData.title = body.title
    if (body.description !== undefined) updateData.description = body.description
    if (body.type !== undefined) updateData.type = body.type
    if (body.priority !== undefined) updateData.priority = body.priority
    if (body.status !== undefined) updateData.status = body.status
    if (body.assigneeId !== undefined) updateData.assigneeId = body.assigneeId
    if (body.dueDate !== undefined) {
      updateData.dueDate = body.dueDate ? new Date(body.dueDate) : null
    }

    const task = await tasks.update(id, updateData)
    if (task.dealId && dealTaskStep(task.id)) await syncDealWorkflowAfterChange({ dealId: task.dealId }, session.id)
    return NextResponse.json({ data: task })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    const status = message.includes('not found') || message.includes('Invalid') ? 400 : 500
    if (status === 500) console.error('Failed to update task:', error)
    return NextResponse.json({ error: status === 400 ? 'Validation failed' : 'Failed to update task', message }, { status })
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied=requireSectionAccess(session,'tasks');if(denied)return denied

    const { id } = await params

    // IDOR-fix: проверка владения.
    const existing = await tasks.findById(id)
    if (!existing||existing.deletedAt) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    if (!canEditTask(session,existing)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    if (dealTaskStep(id)) return NextResponse.json({ error: 'Conflict', message: 'Автоматическая задача закрывается вместе с этапом сделки.' }, { status: 409 })
    await tasks.softDelete(id)
    return NextResponse.json({ data: { id }, message: 'Task deleted' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    const status = message.includes('not found') ? 404 : 500
    return NextResponse.json({ error: 'Failed to delete task', message }, { status })
  }
}
