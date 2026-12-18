/**
 * POST /api/tasks/[id]/reschedule — перенос задачи (PLAT-01).
 *
 * Помечает старую задачу failed/cancelled (с причиной) и создаёт новую с
 * переносом даты и сохранением lineage (parentTaskId/originalTaskId).
 *
 * Тело: { dueDate: ISO, failedReason?: string, cancel?: boolean, assigneeId?: string }
 */

import { NextRequest, NextResponse } from 'next/server'
import { tasks } from '@/lib/db/tasks'
import { getSession } from '@/lib/auth/session'
import { requireSectionAccess } from '@/lib/auth/permissions'
import {taskAuthorization,taskMutationError} from '@/lib/auth/task-mutation'
import { scheduleCalendarReconcileForUsers } from '@/lib/google-calendar/schedule'

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied=requireSectionAccess(session,'tasks');if(denied)return denied

    const { id } = await params

    const body = await request.json()
    if(body.assigneeId===null)return NextResponse.json({error:'Validation failed',message:'При переносе нельзя удалить исполнителя.'},{status:400})
    if (!body.dueDate||!Number.isFinite(Date.parse(body.dueDate))) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'dueDate is required' },
        { status: 400 }
      )
    }

    const previous = await tasks.findById(id)
    const newTask = await tasks.reschedule(id, new Date(body.dueDate), {
      failedReason: body.failedReason,
      cancel: body.cancel === true,
      assigneeId: body.assigneeId,
    },taskAuthorization(session,body.assigneeId),session.id)

    scheduleCalendarReconcileForUsers([previous?.assigneeId, newTask.assigneeId])
    return NextResponse.json({ data: newTask }, { status: 201 })
  } catch (error) {
    return taskMutationError(error,'reschedule task')
  }
}
