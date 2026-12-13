import { beforeEach, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth/session'

const db = vi.hoisted(() => ({ project: { findFirst: vi.fn() }, projectPayment: { findFirst: vi.fn() } }))
vi.mock('@/lib/db/prisma', () => ({ prisma: db }))

import { requireProjectPaymentAccess } from '@/lib/auth/project-payment-access'

const manager: SessionUser = {
  id: 'manager-1', name: 'Менеджер', email: 'manager@example.test', isActive: true, roleCodes: ['manager_designer'],
}

beforeEach(() => {
  vi.resetAllMocks()
  db.project.findFirst.mockResolvedValue({ managerId: 'other-manager' })
  db.projectPayment.findFirst.mockResolvedValue({ Project: { managerId: 'other-manager' } })
})

it('проверяет доступ к оплатам по заказу и отдельному этапу', async () => {
  expect((await requireProjectPaymentAccess(manager, { projectId: 'order-1' }))?.status).toBe(403)
  expect((await requireProjectPaymentAccess(manager, { paymentId: 'payment-1' }))?.status).toBe(403)
  db.project.findFirst.mockResolvedValueOnce({ managerId: manager.id })
  expect(await requireProjectPaymentAccess(manager, { projectId: 'own-order' })).toBeNull()
})

it('различает бухгалтерскую роль, отсутствующий заказ и запрос без сессии', async () => {
  const accountant: SessionUser = { ...manager, roleCodes: ['accountant'] }
  expect((await requireProjectPaymentAccess(null, { projectId: 'order-1' }))?.status).toBe(401)
  expect(await requireProjectPaymentAccess(accountant, { projectId: 'order-1' })).toBeNull()
  db.project.findFirst.mockResolvedValueOnce(null)
  expect((await requireProjectPaymentAccess(accountant, { projectId: 'missing' }))?.status).toBe(404)
})
