import { expect, it, vi } from 'vitest'
import { POST } from '@/app/api/org/week-plans/route'

const user = vi.hoisted(() => ({ id: 'employee', roleCodes: ['installer'] }))
const plan = vi.hoisted(() => vi.fn())
const sync = vi.hoisted(() => vi.fn())
vi.mock('@/lib/auth/session', () => ({ getSession: async () => (user.roleCodes.length ? user : null) }))
vi.mock('@/lib/db/org-week-recurring', () => ({ planRecurring: plan }))
vi.mock('@/lib/google-calendar/schedule', () => ({ scheduleCalendarReconcileForUsers: sync }))

function request(action: string) {
  return new Request('http://localhost/api/org/week-plans', {
    method: 'POST',
    body: JSON.stringify({
      action,
      planId: 'week',
      ownerId: 'another',
      actorId: 'another',
      selection: ['date'],
    }),
  })
}

it('проверяет сессию и берёт владельца только из неё, синхронизирует календарь после записи', async () => {
  user.roleCodes = []
  expect((await POST(request('addRecurring'))).status).toBe(401)
  expect(plan).not.toHaveBeenCalled()
  user.roleCodes = ['installer']
  plan.mockResolvedValueOnce({ id: 'week', occurrences: [] })
  expect((await POST(request('forecastRecurring'))).status).toBe(200)
  expect(plan).toHaveBeenLastCalledWith('employee', 'week')
  expect(sync).not.toHaveBeenCalled()
  plan.mockResolvedValueOnce({ id: 'week', added: 1 })
  expect((await POST(request('addRecurring'))).status).toBe(200)
  expect(plan).toHaveBeenLastCalledWith('employee', 'week', ['date'])
  expect(sync).toHaveBeenCalledWith(['employee'])
  plan.mockResolvedValueOnce({ id: 'week', added: 0 })
  await POST(request('addRecurring'))
  expect(sync).toHaveBeenCalledTimes(1)
})
