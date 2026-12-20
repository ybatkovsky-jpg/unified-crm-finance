/**
 * PATCH /api/tasks/[id] — редактирование задачи (reassign, dueDate, status). PLAT-01.
 * Перенос даты — здесь (простой PATCH dueDate). Полный перенос с lineage — /reschedule.
 * DELETE — мягкое удаление.
 *
 * IDOR-fix: доступ по сессии — директор либо assignee/createdBy задачи.
 */

import {
  completeDealWorkflowStep,
  syncDealWorkflowAfterChange,
} from '@/lib/db/deal-workflow'
import { dealTaskStep, isDealSalesStep } from '@/lib/deal-workflow'
import { NextRequest, NextResponse } from 'next/server'
import { tasks } from '@/lib/db/tasks'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import {taskAuthorization,taskMutationError} from '@/lib/auth/task-mutation'
import { scheduleCalendarReconcileForUsers } from '@/lib/google-calendar/schedule'

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied=requireSectionAccess(session,'tasks');if(denied)return denied

    const { id } = await params

    const body = await request.json()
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
    if (body.durationMinutes !== undefined) updateData.durationMinutes = body.durationMinutes
    if (body.checkedItems !== undefined) updateData.checkedItems = body.checkedItems
    if (body.reminderOffsets !== undefined) updateData.reminderOffsets = body.reminderOffsets

    const step = dealTaskStep(id)
    const previous = await tasks.findById(id)

    // Завершение шага воронки: задача закрывается, сделка переходит на
    // следующую стадию, а sync создаёт задачу уже новой стадии. Проверка прав
    // выполняется в той же транзакции, что и смена стадии.
    if (step && isDealSalesStep(step) && body.status === 'done') {
      if (body.checkedItems !== undefined) return NextResponse.json({error:'Update checklist separately before completing deal step'},{status:400})
      await completeDealWorkflowStep(id, session.id, taskAuthorization(session, body.assigneeId))
      const { status: _completedStatus, ...rest } = updateData
      const task = Object.keys(rest).length > 0
        ? await tasks.update(id, rest, taskAuthorization(session, body.assigneeId), session.id)
        : await tasks.findById(id)
      if (task?.dealId) await syncDealWorkflowAfterChange({ dealId: task.dealId }, session.id)
      scheduleCalendarReconcileForUsers([previous?.assigneeId, task?.assigneeId])
      return NextResponse.json({ data: task })
    }

    const task = await tasks.update(id, updateData, taskAuthorization(session, body.assigneeId), session.id)
    if (task.dealId && dealTaskStep(task.id)) await syncDealWorkflowAfterChange({ dealId: task.dealId }, session.id)
    scheduleCalendarReconcileForUsers([previous?.assigneeId, task.assigneeId])
    return NextResponse.json({ data: task })
  } catch (error) {
    return taskMutationError(error,'update task')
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

    const task=await tasks.softDelete(id,taskAuthorization(session,undefined),session.id)
    scheduleCalendarReconcileForUsers([task.assigneeId])
    return NextResponse.json({ data: { id }, message: 'Task deleted' })
  } catch (error) {
    return taskMutationError(error,'delete task')
  }
}
