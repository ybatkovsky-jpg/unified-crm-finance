import { lockGraphActivity } from './org-graph-activity'
import { graphParticipants } from '../org/graph-participants'
import { workDay } from '../org/cover'
import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { validateGraph, type ProcessGraph } from '@/lib/org/process-graph'
import {
  advance,
  initialize,
  completeNode,
  isComplete,
  type RuntimeState,
} from '@/lib/org/process-graph-runtime'
import { ConflictError, NotFoundError, ValidationError } from './errors'
type Tx = Prisma.TransactionClient
const json = (s: RuntimeState) => s as unknown as Prisma.InputJsonValue
async function sync(
  tx: Tx,
  runId: string,
  graph: ProcessGraph,
  state: RuntimeState,
  actorId: string,
  now = new Date(),
  retry = false,
) {
  let reason: string | null = null
  const run = await tx.orgProcessGraphRun.findUniqueOrThrow({ where: { id: runId } })
  const journal = Array.isArray(run.journal) ? [...run.journal] : []
  for (const n of graph.nodes.filter((n) => state.nodes[n.id] === 'active' && n.kind === 'task')) {
    if (await tx.orgProcessGraphWork.findUnique({ where: { runId_nodeId: { runId, nodeId: n.id } } }))
      continue
    const day = workDay(now)
    const rows = await tx.functionAssignment.findMany({
      where: {
        functionId: n.functionId,
        OrgFunction: { deletedAt: null },
        User: { isActive: true, deletedAt: null },
      },
      include: {
        covers: {
          where: {
            cancelledAt: null,
            startsOn: { lte: day },
            endsOn: { gte: day },
            substitute: { isActive: true, deletedAt: null },
          },
          orderBy: { startsOn: 'desc' },
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    })
    const assignments = rows.map((r) => ({
      userId: r.userId,
      role: r.role,
      substituteId: r.covers[0]?.substituteId,
    }))
    const { recipient, head, assigneeId, reviewerId } = graphParticipants(n, assignments, run.startedBy)
    if (!assigneeId || !reviewerId) {
      reason =
        '«' +
        n.title +
        '». ' +
        (!assigneeId
          ? 'Получатель недоступен. Проверьте назначение сотрудника на функцию и повторите запуск шага.'
          : 'Нужен отдельный согласующий. Проверьте роли и замещения и повторите запуск шага.')
      continue
    }
    journal.push({
      action: 'assign',
      nodeId: n.id,
      assigneeId,
      reviewerId,
      ...(recipient?.substituteId ? { coveredUserId: recipient.userId } : {}),
      ...(head?.substituteId ? { coveredReviewerId: head.userId } : {}),
      actorId,
      at: new Date().toISOString(),
    })
    const dueDate = new Date(+now + n.hours! * 3600000)
    const task = await tx.task.create({
      data: {
        id: randomUUID(),
        title: n.title,
        description: n.description?.trim() || null,
        checklist: n.checklist ?? [],
        checkedItems: [],
        type: 'org',
        status: 'todo',
        orgFunctionId: n.functionId,
        assigneeId,
        createdBy: actorId,
        dueDate,
        updatedAt: new Date(),
      },
    })
    await tx.orgProcessGraphWork.create({
      data: {
        runId,
        nodeId: n.id,
        taskId: task.id,
        assigneeId,
        reviewerId,
        dueDate,
        journal: [{ action: 'activate', actorId, at: new Date().toISOString() }],
      },
    })
  }
  // Only polling tasks release their delay immediately. They remain actionable until approved.
  const work = await tx.orgProcessGraphWork.findMany({ where: { runId } })
  for (const check of graph.nodes.filter((n) => n.kind === 'result')) {
    if (state.nodes[check.taskId!] === 'active' && work.some((w) => w.nodeId === check.taskId)) {
      const edge = graph.edges.find((e) => e.source === check.taskId)!
      state.edges[edge.id] = 'taken'
    }
  }
  state = advance(graph, state)
  const timers = state.timers ?? {}
  for (const delay of graph.nodes.filter((n) => n.kind === 'delay' && state.nodes[n.id] === 'active')) {
    const timer = timers[delay.id]
    const next = graph.nodes.find((n) => n.id === graph.edges.find((e) => e.source === delay.id)?.target)
    const expires = timer && next?.kind === 'result' ? timer.started + next.timeoutMinutes! * 60000 : Infinity
    if (timer && timer.due <= +now && +now >= expires) {
      if (!retry) {
        reason = 'Истёк срок ожидания: ' + next?.title
        continue
      }
      delete timers[delay.id]
    }
    if (!timers[delay.id]) {
      const due = +now + delay.minutes! * 60000
      timers[delay.id] = { due, started: +now, attempt: 1 }
      journal.push({
        action: 'wait',
        nodeId: delay.id,
        at: now.toISOString(),
        due: new Date(due).toISOString(),
      })
    }
  }
  state.timers = timers
  const due = Math.min(...Object.values(timers).map((t) => t.due))
  const wakeAt = reason || !Number.isFinite(due) ? null : new Date(due)
  return tx.orgProcessGraphRun.update({
    where: { id: runId },
    data: {
      wakeAt,
      state: json(state),
      journal,
      reason,
      status: reason ? 'blocked' : isComplete(state) ? 'done' : 'active',
    },
    include: { work: true, version: true },
  })
}
export function wakeGraph(runId: string, now: Date) {
  return prisma.$transaction(
    async (extended) => {
      const tx = extended as unknown as Tx
      await tx.$queryRaw`SELECT id FROM "OrgProcessGraphRun" WHERE id=${runId} FOR UPDATE`
      const run = await tx.orgProcessGraphRun.findUnique({
        where: { id: runId },
        include: { work: true, version: true },
      })
      if (!run || run.status !== 'active' || !run.wakeAt || run.wakeAt > now) return
      const graph = validateGraph(run.version.graph)
      let state = run.state as unknown as RuntimeState
      const journal = Array.isArray(run.journal) ? [...run.journal] : []
      for (const [id, timer] of Object.entries(state.timers ?? {})) {
        if (timer.due > +now || state.nodes[id] !== 'active') continue
        const delay = graph.nodes.find((n) => n.id === id)!
        state = completeNode(graph, state, id)
        delete state.timers![id]
        const check = graph.nodes.find((n) => n.id === graph.edges.find((e) => e.source === id)?.target)
        if (check?.kind !== 'result') {
          journal.push({ action: 'elapsed', nodeId: id, at: now.toISOString() })
          continue
        }
        const task = run.work.find((w) => w.nodeId === check.taskId)
        const passed =
          task?.status === 'done' || (check.condition === 'submitted' && task?.status === 'review')
        const choice = passed ? 'yes' : 'no'
        journal.push({
          action: 'check',
          nodeId: check.id,
          taskId: task?.taskId ?? null,
          attempt: timer.attempt,
          choice,
          at: now.toISOString(),
        })
        state = completeNode(graph, state, check.id, choice)
        if (!passed) {
          const expires = timer.started + check.timeoutMinutes! * 60000
          state.timers![id] = {
            ...timer,
            attempt: timer.attempt + 1,
            due: Math.min(+now + delay.minutes! * 60000, expires),
          }
        }
      }
      await tx.orgProcessGraphRun.update({ where: { id: runId }, data: { journal } })
      return sync(tx, runId, graph, state, run.startedBy, now)
    },
    { isolationLevel: 'ReadCommitted' },
  )
}

export async function launchGraphTx(
  tx: Tx,
  versionId: string,
  eventKey: string,
  actorId: string,
  scheduledFor?: Date,
) {
  await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${eventKey}))::text`
  const existing = await tx.orgProcessGraphRun.findUnique({
    where: { eventKey },
    include: { work: true, version: true },
  })
  if (existing) {
    if (existing.versionId !== versionId || existing.startedBy !== actorId)
      throw new ConflictError('Ключ уже занят')
    return existing
  }
  const activity = await lockGraphActivity(tx, versionId)
  if (activity.pausedAt || (scheduledFor && activity.resumedAt && scheduledFor <= activity.resumedAt))
    return null
  const version = await tx.orgProcessGraphVersion.findUnique({ where: { id: versionId } })
  if (!version) throw new NotFoundError('Версия недоступна')
  const graph = validateGraph(version.graph),
    state = initialize(graph)
  const run = await tx.orgProcessGraphRun.create({
    data: { versionId, eventKey, startedBy: actorId, state: json(state) },
  })
  return sync(tx, run.id, graph, state, actorId)
}
export function launchGraph(versionId: string, eventKey: string, actorId: string) {
  return prisma.$transaction(
    async (tx) => {
      const run = await launchGraphTx(tx as unknown as Tx, versionId, eventKey, actorId)
      if (!run) throw new ConflictError('Новые запуски процесса приостановлены')
      return run
    },
    {
      isolationLevel: 'ReadCommitted',
    },
  )
}
export async function actGraph(
  runId: string,
  nodeId: string,
  action: string,
  actorId: string,
  manage: boolean,
  reason?: string,
  choice?: 'yes' | 'no',
  change?: { index: number; checked: boolean },
) {
  return prisma.$transaction(
    async (extended) => {
      const tx = extended as unknown as Tx
      await tx.$queryRaw`SELECT id FROM "OrgProcessGraphRun" WHERE id=${runId} FOR UPDATE`
      const run = await tx.orgProcessGraphRun.findUnique({
        where: { id: runId },
        include: { version: true, work: { include: { task: { select: { checkedItems: true } } } } },
      })
      if (!run) throw new NotFoundError('Запуск недоступен')
      const graph = validateGraph(run.version.graph),
        state = run.state as unknown as RuntimeState
      if (action === 'retry' && manage && run.status === 'blocked')
        return sync(tx, runId, graph, state, actorId, new Date(), true)
      if (run.status === 'done' || run.status === 'stopped' || state.nodes[nodeId] !== 'active')
        throw new ConflictError('Шаг не активен')
      const node = graph.nodes.find((n) => n.id === nodeId)
      if (node?.kind === 'decision') {
        if (!manage && run.startedBy !== actorId) throw new NotFoundError('Решение недоступно')
        if (action !== 'decide' || !['yes', 'no'].includes(choice ?? ''))
          throw new ValidationError('Выберите Да или Нет')
        await tx.orgProcessGraphRun.update({
          where: { id: runId },
          data: {
            journal: [
              ...(Array.isArray(run.journal) ? run.journal : []),
              { action: 'decide', nodeId, choice: choice!, actorId, at: new Date().toISOString() },
            ],
          },
        })
        return sync(tx, runId, graph, completeNode(graph, state, nodeId, choice), actorId)
      }
      const work = run.work.find((w) => w.nodeId === nodeId)
      if (!work || ![work.assigneeId, work.reviewerId].includes(actorId))
        throw new NotFoundError('Поручение недоступно')
      if (action === 'checkItem') {
        if (
          actorId !== work.assigneeId ||
          !['working', 'returned'].includes(work.status) ||
          !work.taskId ||
          !work.task
        )
          throw new ConflictError('Менять отметки может только исполнитель до сдачи поручения')
        if (
          !change ||
          !Number.isInteger(change.index) ||
          change.index < 0 ||
          !node?.checklist?.[change.index] ||
          typeof change.checked !== 'boolean'
        )
          throw new ValidationError('Неверный пункт чек-листа')
        const checked = new Set(work.task.checkedItems)
        if (checked.has(change.index) === change.checked) return run
        if (change.checked) checked.add(change.index)
        else checked.delete(change.index)
        await tx.task.update({
          where: { id: work.taskId },
          data: { checkedItems: [...checked].sort((a, b) => a - b), updatedAt: new Date() },
        })
        await tx.orgProcessGraphWork.update({
          where: { id: work.id },
          data: {
            journal: [
              ...(Array.isArray(work.journal) ? work.journal : []),
              {
                action,
                actorId,
                at: new Date().toISOString(),
                index: change.index,
                checked: change.checked,
              },
            ],
          },
        })
        return tx.orgProcessGraphRun.findUniqueOrThrow({
          where: { id: runId },
          include: { work: true, version: true },
        })
      }
      if (
        action === 'submit' &&
        actorId === work.assigneeId &&
        node?.requireChecklist &&
        node.checklist?.some((_, index) => !work.task?.checkedItems.includes(index))
      )
        throw new ConflictError('Перед сдачей отметьте все пункты чек-листа')
      let status: string
      if (action === 'submit' && actorId === work.assigneeId && ['working', 'returned'].includes(work.status))
        status = 'review'
      else if (action === 'approve' && actorId === work.reviewerId && work.status === 'review')
        status = 'done'
      else if (action === 'return' && actorId === work.reviewerId && work.status === 'review')
        status = 'returned'
      else throw new ConflictError('Переход недоступен')
      if (action === 'return' && (!reason?.trim() || reason.length > 4000))
        throw new ValidationError('Укажите причину')
      await tx.orgProcessGraphWork.update({
        where: { id: work.id },
        data: {
          status,
          journal: [
            ...(Array.isArray(work.journal) ? work.journal : []),
            { action, actorId, reason: reason ?? '', at: new Date().toISOString() },
          ],
        },
      })
      if (work.taskId)
        await tx.task.update({
          where: { id: work.taskId },
          data: {
            status: status === 'done' ? 'done' : 'in_progress',
            completedAt: status === 'done' ? new Date() : null,
          },
        })
      return sync(tx, runId, graph, status === 'done' ? completeNode(graph, state, nodeId) : state, actorId)
    },
    { isolationLevel: 'ReadCommitted' },
  )
}

export async function stopGraph(runId: string, actorId: string, manage: boolean, reason: string) {
  if (!manage) throw new NotFoundError('Запуск недоступен')
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 4000)
    throw new ValidationError('Укажите причину остановки')
  return prisma.$transaction(
    async (extended) => {
      const tx = extended as unknown as Tx
      await tx.$queryRaw`SELECT id FROM "OrgProcessGraphRun" WHERE id=${runId} FOR UPDATE`
      const run = await tx.orgProcessGraphRun.findUnique({
        where: { id: runId },
        include: { work: true, version: true },
      })
      if (!run) throw new NotFoundError('Запуск недоступен')
      if (run.status === 'stopped') return run
      if (!['active', 'blocked'].includes(run.status)) throw new ConflictError('Запуск уже завершён')
      const event = { action: 'stop', actorId, reason: reason.trim(), at: new Date().toISOString() }
      for (const w of run.work.filter((w) => w.status !== 'done')) {
        await tx.orgProcessGraphWork.update({
          where: { id: w.id },
          data: { status: 'cancelled', journal: [...(Array.isArray(w.journal) ? w.journal : []), event] },
        })
        if (w.taskId)
          await tx.task.update({ where: { id: w.taskId }, data: { status: 'cancelled', completedAt: null } })
      }
      return tx.orgProcessGraphRun.update({
        where: { id: runId },
        data: {
          status: 'stopped',
          wakeAt: null,
          reason: reason.trim(),
          journal: [...(Array.isArray(run.journal) ? run.journal : []), event],
        },
        include: { work: true, version: true },
      })
    },
    { isolationLevel: 'ReadCommitted' },
  )
}
