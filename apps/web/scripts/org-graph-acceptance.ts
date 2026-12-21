// Run from apps/web against a dedicated, migrated local test database only.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { setTimeout as sleep } from 'node:timers/promises'
import { prisma } from '../src/lib/db/prisma'
import { actGraph, launchGraph, stopGraph } from '../src/lib/db/org-graph-runtime'
import { validateGraph } from '../src/lib/org/process-graph'

const exec = promisify(execFile)
const tick = () =>
  exec(process.execPath, ['--import', 'tsx', 'scripts/org-graph-tick.ts'], { timeout: 30000 })
const waitUntil = async (at: Date) => sleep(Math.max(0, +at - Date.now() + 150))

async function verify() {
  const url = new URL(process.env.DATABASE_URL || 'file:///')
  if (
    process.env.ORG_CONTROL_TEST_DB !== '1' ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !['127.0.0.1', 'localhost'].includes(url.hostname) ||
    !/^\/kvant_timer_\w+_test$/.test(url.pathname) ||
    url.search
  )
    throw Error('Нужны ORG_CONTROL_TEST_DB=1 и отдельная локальная база kvant_timer_<имя>_test')
  const [db] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`
  assert.equal('/' + db.name, url.pathname)
  const [owner, worker, head, departmentId, functionId] = Array.from({ length: 5 }, () => randomUUID())
  const users = [owner, worker, head]
  const graph = validateGraph({
    nodes: ['start', 'task', 'delay', 'result', 'end'].map((kind, i) => ({
      id: String(i),
      kind,
      x: i * 250,
      y: 0,
      title: kind,
      ...(i === 1
        ? { functionId, hours: 1 }
        : i === 2
          ? { minutes: 1 }
          : i === 3
            ? { taskId: '1', condition: 'approved', timeoutMinutes: 10 }
            : {}),
    })),
    edges: [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 4],
      [3, 2],
    ].map(([from, to], i) => ({
      id: String(i),
      source: String(from),
      target: String(to),
      ...(i > 2 ? { branch: i === 3 ? 'yes' : 'no' } : {}),
    })),
  })
  const title = 'Проверка таймера ' + functionId
  await prisma.user.createMany({
    data: users.map((id) => ({
      id,
      name: id,
      email: id + '@example.invalid',
      passwordHash: 'disabled',
      updatedAt: new Date(),
    })),
  })
  try {
    await prisma.department.create({ data: { id: departmentId, name: title, updatedAt: new Date() } })
    await prisma.orgFunction.create({
      data: { id: functionId, name: 'Маркетинг', departmentId, updatedAt: new Date() },
    })
    await prisma.functionAssignment.createMany({
      data: [
        { id: randomUUID(), functionId, userId: worker, role: 'responsible' },
        { id: randomUUID(), functionId, userId: head, role: 'head' },
      ],
    })
    const draft = await prisma.orgProcessGraphDraft.create({ data: { title, graph, createdBy: owner } })
    const version = await prisma.orgProcessGraphVersion.create({
      data: { title, graph, draftId: draft.id, number: 1, publishedBy: owner },
    })
    const start = () => launchGraph(version.id, 'manual:' + randomUUID(), owner)
    const stopped = await start()
    await stopGraph(stopped.id, owner, true, 'Остановка во время ожидания')
    const run = await start()
    assert(run.wakeAt)
    assert.equal(run.work.length, 1)
    const taskId = run.work[0].taskId
    assert(taskId)
    const read = () =>
      prisma.orgProcessGraphRun.findUniqueOrThrow({ where: { id: run.id }, include: { work: true } })
    const events = (r: Awaited<ReturnType<typeof read>>) =>
      (r.journal as { action: string; at: string; choice: string; taskId: string }[]).filter(
        (e) => e.action === 'check',
      )
    await prisma.$disconnect()
    await tick()
    const before = await read()
    assert(Date.now() < +run.wakeAt)
    assert.equal(events(before).length, 0)
    assert.equal(+before.wakeAt!, +run.wakeAt)
    console.info('До срока', run.id, run.wakeAt.toISOString())
    await prisma.$disconnect()
    await waitUntil(run.wakeAt)
    await Promise.all([tick(), tick()])
    const waiting = await read()
    assert.equal(waiting.status, 'active')
    assert.deepEqual(
      events(waiting).map((e) => e.choice),
      ['no'],
    )
    assert(Date.parse(events(waiting)[0].at) >= +run.wakeAt)
    assert.deepEqual(
      waiting.work.map((w) => w.taskId),
      [taskId],
    )
    assert(waiting.wakeAt && +waiting.wakeAt >= +run.wakeAt + 60000)
    console.info('Повторное ожидание', waiting.wakeAt.toISOString())
    await actGraph(run.id, '1', 'submit', worker, false)
    await actGraph(run.id, '1', 'approve', head, false)
    await prisma.$disconnect()
    await waitUntil(waiting.wakeAt)
    await Promise.all([tick(), tick()])
    await tick()
    const done = await read()
    assert.equal(done.status, 'done')
    assert.equal(done.wakeAt, null)
    assert.deepEqual(
      events(done).map((e) => [e.choice, e.taskId]),
      [
        ['no', taskId],
        ['yes', taskId],
      ],
    )
    assert(Date.parse(events(done)[1].at) >= +waiting.wakeAt)
    assert.deepEqual(
      done.work.map((w) => w.taskId),
      [taskId],
    )
    assert.equal(await prisma.task.count({ where: { orgFunctionId: functionId } }), 2)
    const cancelled = await prisma.orgProcessGraphRun.findUniqueOrThrow({
      where: { id: stopped.id },
      include: { work: true },
    })
    assert.equal(cancelled.status, 'stopped')
    assert.equal(cancelled.wakeAt, null)
    assert.equal(events(cancelled).length, 0)
    assert.equal(cancelled.work[0].status, 'cancelled')
    console.info('Проверено', JSON.stringify(events(done)), cancelled.status)
  } finally {
    await prisma.user.updateMany({ where: { id: { in: users } }, data: { isActive: false } })
  }
}

verify()
  .catch((error) => {
    console.error(error instanceof Error ? error.message : 'Ошибка проверки таймера')
    process.exitCode = 1
  })
  .finally(() => prisma.$disconnect())
