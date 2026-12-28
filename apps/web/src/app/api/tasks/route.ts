import { initialControl } from '@/lib/db/task-control'
/**
 * Tasks API — PLAT-01.
 *
 * - GET  /api/tasks?projectId=&assigneeId=&status=&type=&dueBefore=&overdue=1
 *        → список задач с фильтрами (мои задачи / просроченные / по проекту)
 * - POST /api/tasks → создать задачу (валидация type/status/assignee в repo)
 */

import { NextRequest, NextResponse } from 'next/server'
import { tasks, TASK_TYPES, TASK_STATUSES } from '@/lib/db/tasks'
import { notifyTaskOverdue, notifyProjectDeadline } from '@/lib/notifications/events'
import { taskTemplates } from '@/lib/db/task-templates'
import { getSession } from '@/lib/auth/session'
import { mayRunLazyReadWrites } from '@/lib/auth/trusted-origin'
import { isAdminOrDirector,requireSectionAccess } from '@/lib/auth/permissions'
import {validateNewTaskLinks} from '@/lib/auth/task-scope'
import {budgetId} from '@/lib/db/budget-validation'
import { prisma } from '@/lib/db/prisma'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { scheduleCalendarReconcileForUsers } from '@/lib/google-calendar/schedule'

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied=requireSectionAccess(session,'tasks');if(denied)return denied

    const sp = request.nextUrl.searchParams
    const overdue = sp.get('overdue') === '1'
    const dealId = sp.get('dealId') ?? undefined

    // IDOR-fix: если запрашивают задачи по сделке, проверить доступ к сделке.
    if (dealId) {
      const isDirector = isAdminOrDirector(session)
      if (!isDirector) {
        const deal = await prisma.deal.findUnique({
          where: { id: dealId, deletedAt: null },
          select: { managerId: true },
        })
        if (!deal) return NextResponse.json({ error: 'Сделка не найдена' }, { status: 404 })
        if (deal.managerId !== session.id) {
          return NextResponse.json({ error: 'Forbidden', message: 'Нет доступа к задачам этой сделки' }, { status: 403 })
        }
      }
    }

    // IDOR-fix: director видит все задачи; прочие — только свои (assigneeId=session.id).
    const isDirector = isAdminOrDirector(session)
    const requestedAssignee = sp.get('assigneeId')
    const effectiveAssignee = isDirector ? (requestedAssignee ?? undefined) : session.id

    // IDOR-fix: не-director может запрашивать задачи только по своим проектам
    // (менеджер проекта или участник). Проверка владения, а не только наличие токена.
    const projectId = sp.get('projectId') ?? undefined
    if (projectId && !isDirector) {
      const project = await prisma.project.findUnique({
        where: { id: projectId, deletedAt: null },
        select: {
          managerId: true,
          ProjectMember: { where: { leftAt: null }, select: { userId: true } },
        },
      })
      if (!project) return NextResponse.json({ error: 'Проект не найден' }, { status: 404 })
      const isMember = project.managerId === session.id || project.ProjectMember.some((m) => m.userId === session.id)
      if (!isMember) {
        return NextResponse.json({ error: 'Forbidden', message: 'Нет доступа к задачам этого проекта' }, { status: 403 })
      }
    }

    // Materialize only after authorization; the response includes committed occurrences.
    // REL-03-FIX-03: ленивые записи только при обычном same-origin/не-браузерном чтении.
    if (mayRunLazyReadWrites(request)) await taskTemplates.materializeInstances()
    const data = await tasks.findWithFilters({
      projectId,
      dealId: sp.get('dealId') ?? undefined,
      assigneeId: effectiveAssignee,
      ...(sp.get('participating')==='1'&&!projectId&&!dealId&&requestedAssignee===session.id
        ? {participant:{id:session.id,lead:isDirector}}:{}),
      status: sp.get('status') ?? undefined,
      type: sp.get('type') ?? undefined,
      dueBefore: sp.get('dueBefore') ?? undefined,
      overdueOnly: overdue,
    })

    // PLAT-02: ленивая просрочка — при чтении задач создаём уведомления
    // исполнителям просроченных (с dedupeKey, чтобы не дублировать).
    // Await best-effort effects so failures are logged before returning the list.
    const now = Date.now()
    const overdueNotifications = Promise.all(
      data
        .filter((t) => t.assigneeId && t.dueDate && new Date(t.dueDate).getTime() < now
          && !['done', 'cancelled', 'failed'].includes(t.status))
        .map((t) => notifyTaskOverdue(t.assigneeId!, t.title, t.id, new Date(t.dueDate!)))
    ).catch((err) => console.error('[tasks GET] overdue notifications failed:', err))

    // PLAT-02: ленивая проверка дедлайнов проектов (60 дней) — создаём уведомления
    // менеджерам проектов, приближающихся к дедлайну.
    const deadline60d = new Date(now + 60 * 24 * 60 * 60 * 1000)
    const deadlineNotifications = prisma.project.findMany({
      where: {
        deletedAt: null,
        status: { notIn: ['completed', 'closed'] },
        endDate: { not: null, lte: deadline60d, gte: new Date() },
      },
      select: { id: true, name: true, managerId: true, endDate: true },
    }).then((projects) =>
      Promise.all(
        projects
          .filter((p) => p.managerId && p.endDate)
          .map((p) => {
            const daysLeft = Math.ceil((new Date(p.endDate!).getTime() - now) / (24 * 60 * 60 * 1000))
            return notifyProjectDeadline(p.managerId!, p.name, p.id, daysLeft)
          })
      )
    ).catch((err) => console.error('[tasks GET] project deadline notifications failed:', err))

    await Promise.all([overdueNotifications, deadlineNotifications])
    return NextResponse.json({ data, count: data.length })
  } catch (error) {
    console.error('Failed to fetch tasks:', error)
    return NextResponse.json(
      { error: 'Failed to fetch tasks', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const denied=requireSectionAccess(session,'tasks');if(denied)return denied

    const body = await request.json()

    if (!body.title) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'title is required' },
        { status: 400 }
      )
    }

    if(['projectId','dealId','contactId','assigneeId'].some(k=>body[k]!=null&&!budgetId(body[k])))return NextResponse.json({error:'Validation failed'},{status:400})
    const assigneeId=body.assigneeId??(isAdminOrDirector(session)?null:session.id)
    const invalid=await validateNewTaskLinks(session,{projectId:body.projectId,dealId:body.dealId,contactId:body.contactId,assigneeId});if(invalid)return invalid
    const control=initialControl(body,assigneeId,session.id)
    if(control?.reviewerId){
      if(!isAdminOrDirector(session)&&control.reviewerId!==session.id)return NextResponse.json({error:'Forbidden'},{status:403})
      if(!await prisma.user.findFirst({where:{id:control.reviewerId,isActive:true,deletedAt:null},select:{id:true}}))
        return NextResponse.json({error:'Проверяющий недоступен'},{status:400})
    }
    const checklist=body.type==='org'?body.checklist:undefined
    if(checklist!==undefined&&(!Array.isArray(checklist)||checklist.length>100||checklist.some(s=>typeof s!=='string'||!s.trim()||s.length>1000)))
      return NextResponse.json({error:'Некорректный чек-лист'},{status:400})
    const createData = {
      ...(checklist!==undefined?{checklist}:{}),
      ...(control?{control:{create:{...control,events:{create:{action:'create',actorId:session.id}}}}}:{}),
      title: body.title,
      description: body.description ?? null,
      type: body.type ?? 'general',
      status: 'todo',
      priority: body.priority ?? 'medium',
      dueDate: body.dueDate ? new Date(body.dueDate) : null,
      durationMinutes: body.durationMinutes ?? null,
      reminderOffsets: body.reminderOffsets ?? [],
      contactId: body.contactId ?? null,
      projectId: body.projectId ?? null,
      dealId: body.dealId ?? null,
      assigneeId,
      // IDOR-fix: createdBy всегда из сессии (раньше 'system' — несуществующий FK).
      createdBy: session.id,
    }

    const task = await tasks.create(createData,session.id)
    scheduleCalendarReconcileForUsers([task.assigneeId])
    return NextResponse.json({ data: task }, { status: 201 })
  } catch (error) {
    if (error && typeof error === 'object' && typeof (error as { statusCode?: unknown }).statusCode === 'number') {
      return mapErrorToResponse(error, 'create task')
    }
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (
      message.includes('Invalid task') ||
      message.includes('not found')
    ) {
      return NextResponse.json({ error: 'Validation failed', message }, { status: 400 })
    }
    console.error('Failed to create task:', error)
    return NextResponse.json({ error: 'Failed to create task', message }, { status: 500 })
  }
}
