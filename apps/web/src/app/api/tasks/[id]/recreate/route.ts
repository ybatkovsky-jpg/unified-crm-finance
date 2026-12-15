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
import {canEditTask,validateTaskAssignment} from '@/lib/auth/task-scope'
import {budgetId} from '@/lib/db/budget-validation'

export async function POST(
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

    const newTask = await tasks.recreate(id, new Date(body.dueDate), body.failedReason, body.assigneeId)

    return NextResponse.json({ data: newTask }, { status: 201 })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    const status = message.includes('not found') ? 404 : 500
    if (status === 500) console.error('Failed to recreate task:', error)
    return NextResponse.json({ error: 'Failed to recreate task', message }, { status })
  }
}
