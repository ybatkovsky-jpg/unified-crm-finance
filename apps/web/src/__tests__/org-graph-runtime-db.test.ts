import { randomUUID } from 'node:crypto'
import { it, expect } from 'vitest'
import { prisma } from '@/lib/db/prisma'
import { launchGraph, actGraph, stopGraph } from '@/lib/db/org-graph-runtime'
import { enqueueStageGraphRuns } from '@/lib/db/org-graph-triggers'
import { graphFunctions, validateGraphPeople } from '@/lib/db/org-graph-people'
import { validateGraph } from '@/lib/org/process-graph'
import { setGraphPaused } from '@/lib/db/org-graph-activity'
import { tick } from '@/lib/db/org-graph-tick'
import type { Prisma } from '@prisma/client'
it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')(
  'parallel approval, immutable versions, blocked retry and duplicate trigger/tick',
  async () => {
    const [boss, worker, reviewer, departmentId, functionId, stageId] = Array.from({ length: 6 }, () =>
      randomUUID(),
    )
    const users = [boss, worker, reviewer]
    await prisma.user.createMany({
      data: users.map((id) => ({
        id,
        name: id,
        email: id + '@example.invalid',
        passwordHash: 'disabled',
        updatedAt: new Date(),
      })),
    })
    await prisma.department.create({ data: { id: departmentId, name: departmentId, updatedAt: new Date() } })
    await prisma.orgFunction.create({
      data: { id: functionId, departmentId, name: 'Graph test', updatedAt: new Date() },
    })
    const graph = {
      nodes: ['start', 'fork', 'task', 'task', 'join', 'decision', 'end', 'end'].map((kind, i) => ({
        id: String(i),
        kind,
        title: String(i),
        x: 0,
        y: i,
        ...(kind === 'task' ? { functionId, hours: 1 } : {}),
      })),
      edges: [
        [0, 1],
        [1, 2],
        [1, 3],
        [2, 4],
        [3, 4],
        [4, 5],
        [5, 6],
        [5, 7],
      ].map(([source, target], i) => ({
        id: String(i),
        source: String(source),
        target: String(target),
        ...(i === 6 ? { branch: 'yes' } : i === 7 ? { branch: 'no' } : {}),
      })),
    }
    const draft = await prisma.orgProcessGraphDraft.create({
      data: { title: 'Test', graph, createdBy: boss },
    })
    const v = await prisma.orgProcessGraphVersion.create({
      data: { draftId: draft.id, title: 'Test', number: 1, graph, publishedBy: boss },
    })
    const key = randomUUID()
    try {
      const blocked = await launchGraph(v.id, key, boss)
      expect(blocked.status).toBe('blocked')
      expect(blocked.work).toHaveLength(0)
      await prisma.functionAssignment.createMany({
        data: [
          { id: randomUUID(), functionId, userId: worker, role: 'responsible' },
          { id: randomUUID(), functionId, userId: reviewer, role: 'head' },
        ],
      })
      const run = await actGraph(blocked.id, '', 'retry', boss, true)
      expect(run.work).toHaveLength(2)
      expect((await launchGraph(v.id, key, boss)).id).toBe(run.id)
      await prisma.orgProcessGraphVersion.create({
        data: {
          draftId: draft.id,
          title: 'New',
          number: 2,
          graph: { ...graph, nodes: graph.nodes.map((n) => ({ ...n, title: 'new' })) },
          publishedBy: boss,
        },
      })
      const paused = await setGraphPaused(draft.id, draft.updatedAt.toISOString(), true, boss)
      await expect(setGraphPaused(draft.id, draft.updatedAt.toISOString(), false, boss)).rejects.toThrow(
        'изменена',
      )
      await expect(launchGraph(v.id, randomUUID(), boss)).rejects.toThrow('приостановлены')
      const latestVersion = await prisma.orgProcessGraphVersion.findFirstOrThrow({
        where: { draftId: draft.id, number: 2 },
      })
      await expect(launchGraph(latestVersion.id, randomUUID(), boss)).rejects.toThrow('приостановлены')
      expect((await launchGraph(v.id, key, boss)).version.number).toBe(1)
      await expect(actGraph(run.id, '2', 'approve', worker, false)).rejects.toThrow()
      await actGraph(run.id, '2', 'submit', worker, false)
      await actGraph(run.id, '2', 'return', reviewer, false, 'fix')
      await actGraph(run.id, '2', 'submit', worker, false)
      const first = await actGraph(run.id, '2', 'approve', reviewer, false)
      expect(first.state).toMatchObject({ nodes: { '4': 'pending', '5': 'pending' } })
      await actGraph(run.id, '3', 'submit', worker, false)
      const joined = await actGraph(run.id, '3', 'approve', reviewer, false)
      expect(joined.state).toMatchObject({ nodes: { '4': 'done', '5': 'active' } })
      expect((await actGraph(run.id, '5', 'decide', boss, true, undefined, 'no')).status).toBe('done')
      const skipped = await prisma.orgProcessGraphTrigger.create({
        data: { versionId: v.id, actorId: boss, nextAt: new Date(Date.now() - 60000), intervalMinutes: 60 },
      })
      const skippedStage = await prisma.orgProcessGraphTrigger.create({
        data: { versionId: v.id, actorId: boss, stageId },
      })
      await prisma.$transaction((tx) =>
        enqueueStageGraphRuns(tx as unknown as Prisma.TransactionClient, stageId, randomUUID()),
      )
      await tick()
      expect(await prisma.orgProcessGraphRun.count({ where: { versionId: v.id } })).toBe(1)
      await setGraphPaused(draft.id, paused.updatedAt.toISOString(), false, boss)
      await tick()
      expect(await prisma.orgProcessGraphRun.count({ where: { versionId: v.id } })).toBe(1)
      const next = await prisma.orgProcessGraphTrigger.findUniqueOrThrow({ where: { id: skipped.id } })
      expect(next.enabled).toBe(true)
      expect(+next.nextAt!).toBe(+skipped.nextAt! + 3600000)
      await tick(next.nextAt!)
      expect(await prisma.orgProcessGraphRun.count({ where: { versionId: v.id } })).toBe(2)
      expect(
        await prisma.auditLog.count({
          where: { entityId: draft.id, userId: boss, action: { in: ['pause', 'resume'] } },
        }),
      ).toBe(2)
      await prisma.orgProcessGraphTrigger.updateMany({
        where: { id: { in: [skipped.id, skippedStage.id] } },
        data: { enabled: false },
      })
      const stopKey = randomUUID()
      const stopping = await launchGraph(v.id, stopKey, boss)
      await actGraph(stopping.id, '2', 'submit', worker, false)
      await actGraph(stopping.id, '2', 'approve', reviewer, false)
      await expect(stopGraph(stopping.id, worker, false, 'unauthorized')).rejects.toThrow()
      await expect(stopGraph(stopping.id, boss, true, '')).rejects.toThrow()
      const stopped = await stopGraph(stopping.id, boss, true, 'Остановлено владельцем')
      expect(stopped.status).toBe('stopped')
      expect(stopped.work.find((w) => w.nodeId === '2')?.status).toBe('done')
      const cancelled = stopped.work.find((w) => w.nodeId === '3')!
      expect(cancelled.status).toBe('cancelled')
      expect(await prisma.task.findUniqueOrThrow({ where: { id: cancelled.taskId! } })).toMatchObject({
        status: 'cancelled',
      })
      expect((await stopGraph(stopping.id, boss, true, 'repeat')).journal).toEqual(stopped.journal)
      await expect(actGraph(stopping.id, '3', 'submit', worker, false)).rejects.toThrow()
      await expect(actGraph(stopping.id, '', 'retry', boss, true)).rejects.toThrow()
      expect((await launchGraph(v.id, stopKey, boss)).status).toBe('stopped')
      expect(await prisma.orgProcessGraphWork.count({ where: { runId: stopping.id } })).toBe(2)
      const polling = {
        nodes: ['start', 'task', 'delay', 'result', 'end'].map((kind, i) => ({
          kind,
          id: String(i),
          title: kind,
          x: i,
          y: 0,
          ...(i === 1
            ? { hours: 2, functionId }
            : i === 2
              ? { minutes: 1 }
              : i === 3
                ? { taskId: '1', condition: 'approved', timeoutMinutes: 3 }
                : {}),
        })),
        edges: [
          [0, 1],
          [1, 2],
          [2, 3],
          [3, 4],
          [3, 2],
        ].map(([s, t], i) => ({
          id: String(i),
          source: String(s),
          target: String(t),
          ...(i === 3 ? { branch: 'yes' } : i === 4 ? { branch: 'no' } : {}),
        })),
      }
      const loop = await prisma.orgProcessGraphVersion.create({
        data: { draftId: draft.id, title: 'Ожидание', number: 3, graph: polling, publishedBy: boss },
      })
      const test = await launchGraph(loop.id, randomUUID(), boss)
      const when = +test.wakeAt!
      expect(when).toBeGreaterThan(Date.now() + 50000)
      const read = () =>
        prisma.orgProcessGraphRun.findUniqueOrThrow({ where: { id: test.id }, include: { work: true } })
      await tick(new Date(when - 1))
      expect(+(await read()).wakeAt!).toBe(when)
      await Promise.all([tick(new Date(when)), tick(new Date(when))])
      expect(+(await read()).wakeAt!).toBe(when + 60000)
      await actGraph(test.id, '1', 'submit', worker, false)
      await actGraph(test.id, '1', 'approve', reviewer, false)
      expect((await read()).status).toBe('active')
      await tick(new Date(when + 60000))
      const ended = await read()
      expect(ended.status).toBe('done')
      expect(ended.work).toHaveLength(1)
      expect((ended.journal as { choice?: string }[]).flatMap((e) => (e.choice ? [e.choice] : []))).toEqual([
        'no',
        'yes',
      ])
      const headGraph = {
        ...polling,
        nodes: polling.nodes.map((n) => (n.kind === 'task' ? { ...n, recipient: 'head' } : n)),
      }
      const headVersion = await prisma.orgProcessGraphVersion.create({
        data: { draftId: draft.id, title: 'Руководитель', number: 4, graph: headGraph, publishedBy: boss },
      })
      const headRun = await launchGraph(headVersion.id, randomUUID(), boss)
      expect(headRun.work[0]).toMatchObject({ assigneeId: reviewer, reviewerId: boss })
      await stopGraph(headRun.id, boss, true, 'Тест')
      const assignment = await prisma.functionAssignment.findFirstOrThrow({
        where: { functionId, userId: worker },
      })
      const cover = await prisma.functionCover.create({
        data: {
          assignmentId: assignment.id,
          substituteId: boss,
          startsOn: new Date(Date.now() - 86400000),
          endsOn: new Date(Date.now() + 86400000),
          createdBy: boss,
        },
      })
      const substitute = await launchGraph(loop.id, randomUUID(), boss)
      expect(substitute.work[0].assigneeId).toBe(boss)
      await prisma.functionCover.update({
        where: { id: cover.id },
        data: { cancelledAt: new Date(), cancelledBy: boss },
      })
      await stopGraph(substitute.id, boss, true, 'Тест')
      const timed = await launchGraph(loop.id, randomUUID(), boss)
      expect(timed.work[0].assigneeId).toBe(worker)
      await tick(new Date(+timed.wakeAt! + 180000))
      expect((await prisma.orgProcessGraphRun.findUniqueOrThrow({ where: { id: timed.id } })).status).toBe(
        'blocked',
      )
      expect((await actGraph(timed.id, '', 'retry', boss, true)).wakeAt).toBeTruthy()
      await stopGraph(timed.id, boss, true, 'Тест')
      await tick(new Date(+timed.wakeAt! + 240000))
      expect((await prisma.orgProcessGraphRun.findUniqueOrThrow({ where: { id: timed.id } })).status).toBe(
        'stopped',
      )
      const rule = await prisma.orgProcessGraphTrigger.create({
        data: { versionId: v.id, stageId, actorId: boss },
      })
      const historyId = randomUUID()
      for (let i = 0; i < 2; i++)
        await prisma.$transaction((tx) =>
          enqueueStageGraphRuns(tx as unknown as Prisma.TransactionClient, stageId, historyId),
        )
      expect(
        await prisma.orgProcessGraphRun.count({ where: { eventKey: 'stage:' + rule.id + ':' + historyId } }),
      ).toBe(1)
      // Проверяем новый срок после возобновления, а не пропущенный во время паузы.
      const due = new Date(Date.now() + 1000),
        now = new Date(+due + 60000)
      const schedule = await prisma.orgProcessGraphTrigger.create({
        data: { versionId: v.id, actorId: boss, nextAt: due, intervalMinutes: 60 },
      })
      await prisma.orgProcessGraphWork.updateMany({
        where: { run: { eventKey: 'stage:' + rule.id + ':' + historyId } },
        data: { dueDate: due },
      })
      // Отмеченные старые просрочки не должны вытеснять новые за пределы выборки.
      const backlog = await prisma.orgProcessGraphRun.create({
        data: {
          versionId: v.id,
          eventKey: randomUUID(),
          startedBy: boss,
          state: {},
          work: {
            createMany: {
              data: Array.from({ length: 100 }, (_, i) => ({
                nodeId: String(i),
                assigneeId: worker,
                reviewerId: reviewer,
                dueDate: new Date(0),
                journal: [{ action: 'overdue', reviewerId: reviewer, at: new Date(1).toISOString() }],
              })),
            },
          },
        },
      })
      await Promise.all([tick(now), tick(now)])
      await prisma.orgProcessGraphWork.updateMany({
        where: { runId: backlog.id },
        data: { status: 'cancelled' },
      })
      await prisma.orgProcessGraphRun.update({ where: { id: backlog.id }, data: { status: 'stopped' } })
      expect(
        await prisma.orgProcessGraphRun.count({
          where: { eventKey: 'schedule:' + schedule.id + ':' + due.toISOString() },
        }),
      ).toBe(1)
      const overdue = await prisma.orgProcessGraphWork.findMany({
        where: { run: { eventKey: 'stage:' + rule.id + ':' + historyId } },
      })
      for (const w of overdue)
        expect((w.journal as { action: string }[]).filter((e) => e.action === 'overdue')).toHaveLength(1)
      const details = { description: 'Проверьте размеры', checklist: ['Ширина', 'Высота'] }
      const checklistGraph = {
        ...graph,
        nodes: graph.nodes.map((n) =>
          n.kind === 'task' ? { ...n, ...details, requireChecklist: n.id === '2' } : n,
        ),
      }
      const checklistVersion = await prisma.orgProcessGraphVersion.create({
        data: { draftId: draft.id, title: 'Чек-лист', number: 10, graph: checklistGraph, publishedBy: boss },
      })
      const checklistRun = await launchGraph(checklistVersion.id, randomUUID(), boss)
      const taskId = checklistRun.work.find((w) => w.nodeId === '2')!.taskId!
      const check = (index: number, checked = true, actor = worker) =>
        actGraph(checklistRun.id, '2', 'checkItem', actor, false, undefined, undefined, { index, checked })
      const readTask = () => prisma.task.findUniqueOrThrow({ where: { id: taskId } })
      const submit = () => actGraph(checklistRun.id, '2', 'submit', worker, false)
      expect(await readTask()).toMatchObject({ ...details, checkedItems: [] })
      await expect(check(2)).rejects.toMatchObject({ statusCode: 400 })
      await expect(check(0, true, reviewer)).rejects.toMatchObject({ statusCode: 409 })
      await expect(check(0, true, boss)).rejects.toMatchObject({ statusCode: 404 })
      await expect(submit()).rejects.toMatchObject({ statusCode: 409 })
      await Promise.all([check(0), check(1), check(1)])
      expect((await readTask()).checkedItems).toEqual([0, 1])
      const saved = await prisma.orgProcessGraphWork.findUniqueOrThrow({ where: { taskId } })
      expect((saved.journal as { action: string }[]).filter((e) => e.action === 'checkItem')).toHaveLength(2)
      await submit()
      await expect(check(1, false)).rejects.toMatchObject({ statusCode: 409 })
      await actGraph(checklistRun.id, '2', 'return', reviewer, false, 'Сверить ещё раз')
      await check(0, false)
      await expect(submit()).rejects.toMatchObject({ statusCode: 409 })
      await check(0)
      await submit()
      await actGraph(checklistRun.id, '2', 'approve', reviewer, false)
      await expect(check(1, false)).rejects.toMatchObject({ statusCode: 409 })
      await actGraph(checklistRun.id, '3', 'submit', worker, false)
      await stopGraph(checklistRun.id, boss, true, 'Тест завершён')
      // Два исполнителя. Второго выбираем явно, замещение ищем по его назначению.
      const pinned = {
        ...polling,
        nodes: polling.nodes.map((n) =>
          n.kind === 'task' ? { ...n, recipientUserId: boss, reviewerUserId: reviewer } : n,
        ),
      }
      const validatePeople = () =>
        prisma.$transaction((tx) =>
          validateGraphPeople(tx as unknown as Prisma.TransactionClient, validateGraph(pinned)),
        )
      await expect(validatePeople()).rejects.toThrow('больше не занимает')
      const second = await prisma.functionAssignment.create({
        data: { id: randomUUID(), userId: boss, functionId, role: 'responsible' },
      })
      await validatePeople()
      const chosenVersion = await prisma.orgProcessGraphVersion.create({
        data: {
          draftId: draft.id,
          title: 'Назначение по имени',
          number: 11,
          graph: pinned,
          publishedBy: boss,
        },
      })
      const startChosen = () => launchGraph(chosenVersion.id, randomUUID(), reviewer)
      const direct = await startChosen()
      expect(direct.work[0]).toMatchObject({ assigneeId: boss, reviewerId: reviewer })
      const temporary = await prisma.functionCover.create({
        data: {
          assignmentId: second.id,
          substituteId: worker,
          startsOn: new Date(Date.now() - 86400000),
          endsOn: new Date(Date.now() + 86400000),
          createdBy: boss,
        },
      })
      const people = (await graphFunctions()).find((f) => f.id === functionId)!
      expect(people.members.find((m) => m.userId === boss)?.substituteId).toBe(worker)
      const covered = await startChosen()
      expect(covered.work[0]).toMatchObject({ assigneeId: worker, reviewerId: reviewer })
      expect(covered.journal).toContainEqual(
        expect.objectContaining({ action: 'assign', coveredUserId: boss }),
      )
      await prisma.functionCover.update({
        where: { id: temporary.id },
        data: { cancelledAt: new Date(), cancelledBy: boss },
      })
      await prisma.user.update({ where: { id: boss }, data: { isActive: false } })
      const vacant = await startChosen()
      expect(vacant.status).toBe('blocked')
      expect(vacant.work).toHaveLength(0)
      await expect(validatePeople()).rejects.toThrow('больше не занимает')
      await prisma.user.update({ where: { id: boss }, data: { isActive: true } })
      const resumed = await actGraph(vacant.id, '', 'retry', reviewer, true)
      expect(resumed.work[0]).toMatchObject({ assigneeId: boss, reviewerId: reviewer })
      expect(
        await prisma.orgProcessGraphWork.findUnique({ where: { id: covered.work[0].id } }),
      ).toMatchObject({ assigneeId: worker })
      for (const r of [direct, covered, resumed]) await stopGraph(r.id, boss, true, 'Тест назначения')
    } finally {
      await prisma.orgProcessGraphTrigger.updateMany({ where: { actorId: boss }, data: { enabled: false } })
      await prisma.user.updateMany({ where: { id: { in: users } }, data: { isActive: false } })
    }
  },
  60000,
)
