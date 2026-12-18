/**
 * POST /api/tasks/[id]/recreate — пересоздание задачи после неудачи (PLAT-01).
 *
 * Создаёт копию задачи с новой датой; старая помечается failed.
 * failedReason обязателен (почему пересоздаём).
 *
 * Тело: { dueDate: ISO, failedReason: string, assigneeId?: string }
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
    if (!body.failedReason) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'failedReason is required to recreate' },
        { status: 400 }
      )
    }

    const previous = await tasks.findById(id)
    const newTask = await tasks.recreate(id, new Date(body.dueDate), body.failedReason, body.assigneeId,taskAuthorization(session,body.assigneeId),session.id)

    scheduleCalendarReconcileForUsers([previous?.assigneeId, newTask.assigneeId])
    return NextResponse.json({ data: newTask }, { status: 201 })
  } catch (error) {
    return taskMutationError(error,'recreate task')
  }
}
