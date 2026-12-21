import { expect, it, vi } from 'vitest'
import { GET } from '@/app/api/org/graph-runs/route'
import { lastReturn, runHistory } from '@/lib/org/run-history'

const user = vi.hoisted(() => ({ id: 'employee', roleCodes: ['installer'] }))
const runs = vi.hoisted(() => vi.fn(async (_query: unknown) => []))
const versions = vi.hoisted(() => vi.fn(async (_query: unknown) => []))
vi.mock('@/lib/auth/session', () => ({ getSession: async () => user }))
vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    orgProcessGraphRun: { findMany: runs },
    orgProcessGraphVersion: { findMany: versions },
  },
}))

it('сохраняет ограничение по участнику при открытии истории из карточки', async () => {
  user.roleCodes = ['installer']
  versions.mockClear()
  await GET(new Request('http://localhost/api/org/graph-runs?draft=one'))
  expect(runs.mock.lastCall?.[0]).toMatchObject({
    where: {
      version: { draftId: 'one' },
      OR: [
        { startedBy: user.id },
        { work: { some: { OR: [{ assigneeId: user.id }, { reviewerId: user.id }] } } },
      ],
    },
  })
  expect(versions).not.toHaveBeenCalled()
})

it('показывает руководителю историю выбранной версии и сохраняет общий список', async () => {
  user.roleCodes = ['director']
  await GET(new Request('http://localhost/api/org/graph-runs?version=v2'))
  expect(runs.mock.lastCall?.[0]).toMatchObject({ where: { version: { id: 'v2' } } })
  expect(versions.mock.lastCall?.[0]).toMatchObject({ where: { id: 'v2' } })
  await GET(new Request('http://localhost/api/org/graph-runs'))
  expect(runs.mock.lastCall?.[0]).toHaveProperty('where', {})
})

it('объединяет параллельные поручения по времени и сохраняет причину каждого возврата', () => {
  const event = (action: string, minute: number, reason = '') => ({
    action,
    at: new Date(minute * 60000).toISOString(),
    reason,
  })
  const first = {
    nodeId: 'a',
    taskId: '1',
    journal: [
      event('activate', 1),
      event('return', 3, 'Размеры'),
      event('submit', 5, 'Лишнее'),
      event('return', 6, 'Подпись'),
      event('overdue', 7),
      event('stop', 8),
    ],
  }
  const second = { nodeId: 'b', taskId: '2', journal: [event('return', 4, 'Цены')] }
  const journal = [event('assign', 1), event('check', 2), event('stop', 8, 'Отмена')]
  const events = runHistory({ journal, work: [first, second] })
  expect(events.map((e) => e.action)).toEqual([
    'assign',
    'check',
    'return',
    'return',
    'submit',
    'return',
    'overdue',
    'stop',
  ])
  expect(events[3]).toMatchObject({ nodeId: 'b', taskId: '2', reason: 'Цены' })
  expect(events[4].reason).toBeUndefined()
  expect(lastReturn(first)).toBe('Подпись')
  expect(lastReturn(second)).toBe('Цены')
  expect(journal).toHaveLength(3)
})
