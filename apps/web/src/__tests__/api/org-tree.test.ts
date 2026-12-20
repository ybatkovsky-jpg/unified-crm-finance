import { it, expect, vi } from 'vitest'
import { NextRequest } from 'next/server'
import { POST as addDepartment } from '@/app/api/org/departments/route'
import { PATCH as updateDepartment, DELETE as removeDepartment } from '@/app/api/org/departments/[id]/route'
import { POST as addFunction } from '@/app/api/org/functions/route'
import { PATCH as updateFunction, DELETE as removeFunction } from '@/app/api/org/functions/[id]/route'
import { org } from '@/lib/db/org'
const user = vi.hoisted(() => ({ id: 'session', roleCodes: ['installer'] }))
vi.mock('@/lib/auth/session', () => ({ getSession: async () => (user.roleCodes.length ? user : null) }))
vi.mock('@/lib/db/org', () => ({
  org: { saveFunction: vi.fn(), saveDepartment: vi.fn(), deleteDepartment: vi.fn(), deleteFunction: vi.fn() },
}))

const request = () =>
  new NextRequest('http://localhost/api/org/functions', {
    method: 'POST',
    body: JSON.stringify({ name: 'Сайт', departmentId: 'd', result: 'Лиды', updatedBy: 'other' }),
  })
const params = { params: Promise.resolve({ id: 'id' }) }
it('проверяет доступ к структуре при создании, правке и удалении', async () => {
  for (const expected of [401, 403]) {
    user.roleCodes = expected === 401 ? [] : ['installer']
    for (const action of [
      addDepartment,
      updateDepartment,
      removeDepartment,
      addFunction,
      updateFunction,
      removeFunction,
    ]) {
      expect((await action(request(), params)).status).toBe(expected)
    }
  }
  for (const method of Object.values(org)) expect(method).not.toHaveBeenCalled()
})
it('передаёт автора профиля из сессии', async () => {
  user.roleCodes = ['director']
  expect((await addFunction(request())).status).toBe(201)
  expect(org.saveFunction).toHaveBeenCalledWith(
    null,
    expect.objectContaining({ result: 'Лиды' }),
    'session',
    'd',
  )
})
