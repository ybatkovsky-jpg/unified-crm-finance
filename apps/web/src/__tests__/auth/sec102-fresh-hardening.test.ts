import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = 'unit-test-secret-not-production'
})

const m = vi.hoisted(() => ({
  tx: {} as Record<string, any>,
  lockFreshActorForUpdate: vi.fn(),
  lockFinancialWriter: vi.fn(),
  lockFinancialClosure: vi.fn(),
}))
vi.mock('@/lib/db/prisma', () => ({
  prisma: { $transaction: vi.fn(async (cb: (tx: unknown) => unknown) => cb(m.tx)) },
}))
vi.mock('@/lib/auth/fresh-actor', () => ({ lockFreshActorForUpdate: m.lockFreshActorForUpdate }))
vi.mock('@/lib/db/financial-lock-order', () => ({
  lockFinancialWriter: m.lockFinancialWriter,
  lockFinancialClosure: m.lockFinancialClosure,
}))

import { projectPayments } from '@/lib/db/project-payments'
import { invoices } from '@/lib/db/invoices'
import { warehouse } from '@/lib/db/warehouse'

const actor = (roleCodes: string[]) => ({ id: 'actor1', email: 'a@example.invalid', name: 'Actor', roleCodes, isActive: true })

beforeEach(() => {
  vi.clearAllMocks()
  m.tx = {
    $queryRaw: vi.fn().mockResolvedValue([{ id: 'stage1' }]),
    projectPayment: {
      findUnique: vi.fn().mockResolvedValue({ id: 'stage1', receivedAmount: 0, transactionId: null, Project: { contractAmount: 1000, deletedAt: null, managerId: 'm' } }),
      update: vi.fn().mockResolvedValue({ id: 'stage1', plannedAmount: 100 }),
      delete: vi.fn().mockResolvedValue({ id: 'stage1' }),
    },
    financeCreditMovement: { count: vi.fn().mockResolvedValue(0) },
    projectPaymentRefund: { count: vi.fn().mockResolvedValue(0) },
    invoice: { create: vi.fn().mockResolvedValue({ id: 'inv1' }) },
    warehouseItem: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({ id: 'wh1' }) },
  }
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('REL-03-FINAL-HARDENING: fresh U0/U1 re-check for critical operations (SEC102)', () => {
  describe('project-payments update/delete', () => {
    it('rejects deactivated user (fresh=null) without partial write', async () => {
      m.lockFreshActorForUpdate.mockResolvedValue(null)
      await expect(projectPayments.update('stage1', { plannedAmount: 100 }, 'actor1')).rejects.toThrow('Недостаточно финансовых полномочий')
      await expect(projectPayments.delete('stage1', undefined, 'actor1')).rejects.toThrow('Недостаточно финансовых полномочий')
      expect(m.tx.projectPayment.update).not.toHaveBeenCalled()
      expect(m.tx.projectPayment.delete).not.toHaveBeenCalled()
      expect(m.lockFinancialWriter).not.toHaveBeenCalled()
    })

    it('rejects revoked finance role without partial write', async () => {
      m.lockFreshActorForUpdate.mockResolvedValue(actor(['manager_designer']))
      await expect(projectPayments.update('stage1', { plannedAmount: 100 }, 'actor1')).rejects.toThrow('Недостаточно финансовых полномочий')
      await expect(projectPayments.delete('stage1', undefined, 'actor1')).rejects.toThrow('Недостаточно финансовых полномочий')
      expect(m.tx.projectPayment.update).not.toHaveBeenCalled()
      expect(m.tx.projectPayment.delete).not.toHaveBeenCalled()
    })

    it('completes a previously authorized operation when fresh accountant role is still valid', async () => {
      m.lockFreshActorForUpdate.mockResolvedValue(actor(['accountant']))
      await expect(projectPayments.update('stage1', { plannedAmount: 100 }, 'actor1')).resolves.toMatchObject({ id: 'stage1' })
      expect(m.tx.projectPayment.update).toHaveBeenCalledTimes(1)
      await projectPayments.delete('stage1', undefined, 'actor1')
      expect(m.tx.projectPayment.delete).toHaveBeenCalledTimes(1)
    })
  })

  describe('invoices.create', () => {
    const input = { projectId: 'p1', supplierId: 's1', totalAmount: 100 }

    it('rejects deactivated/revoked actor before locking or writing', async () => {
      m.lockFreshActorForUpdate.mockResolvedValueOnce(null)
      await expect(invoices.create(input, undefined, 'actor1')).rejects.toThrow('Недостаточно полномочий')
      m.lockFreshActorForUpdate.mockResolvedValueOnce(actor(['installer']))
      await expect(invoices.create(input, undefined, 'actor1')).rejects.toThrow('Недостаточно полномочий')
      expect(m.tx.invoice.create).not.toHaveBeenCalled()
      expect(m.lockFinancialWriter).not.toHaveBeenCalled()
    })

    it('completes with fresh procurement role', async () => {
      m.lockFreshActorForUpdate.mockResolvedValue(actor(['supply']))
      m.tx.$queryRaw = vi.fn().mockResolvedValueOnce([{ managerId: 'm1' }]).mockResolvedValueOnce([{ id: 's1' }])
      await expect(invoices.create(input, undefined, 'actor1')).resolves.toMatchObject({ id: 'inv1' })
      expect(m.lockFinancialWriter).toHaveBeenCalledTimes(1)
      expect(m.tx.invoice.create).toHaveBeenCalledTimes(1)
    })
  })

  describe('warehouse.create', () => {
    const input = { name: 'Тестовый склад', quantity: 0 }

    it('rejects deactivated/revoked actor before write', async () => {
      m.lockFreshActorForUpdate.mockResolvedValueOnce(null)
      await expect(warehouse.create(input, m.tx as never, 'actor1')).rejects.toThrow('Недостаточно полномочий')
      m.lockFreshActorForUpdate.mockResolvedValueOnce(actor(['installer']))
      await expect(warehouse.create(input, m.tx as never, 'actor1')).rejects.toThrow('Недостаточно полномочий')
      expect(m.tx.warehouseItem.create).not.toHaveBeenCalled()
    })

    it('completes with fresh warehouse role', async () => {
      m.lockFreshActorForUpdate.mockResolvedValue(actor(['storekeeper']))
      await expect(warehouse.create(input, m.tx as never, 'actor1')).resolves.toMatchObject({ id: 'wh1' })
      expect(m.tx.warehouseItem.create).toHaveBeenCalledTimes(1)
    })
  })
})

describe('R3-CLOSE-01: invoice project scope is recomputed from fresh roles inside the transaction', () => {
  const invoiceRow = (managerId: string) => ({
    id: 'inv1', status: 'received', paidAt: null, totalAmount: 100, purchaseRequestId: null,
    Project: { managerId, deletedAt: null },
  })

  beforeEach(() => {
    m.tx.$queryRaw = vi.fn().mockResolvedValue([{ id: 'inv1' }])
    m.tx.invoice = { ...(m.tx.invoice ?? {}), findUnique: vi.fn(), update: vi.fn().mockResolvedValue({ id: 'inv1', notes: 'ok' }) }
    m.tx.transaction = { findFirst: vi.fn().mockResolvedValue(null) }
    m.tx.cashFlowPayment = { findFirst: vi.fn().mockResolvedValue(null) }
    m.tx.approvalRequest = { findFirst: vi.fn().mockResolvedValue(null) }
    m.tx.counterparty = { findFirst: vi.fn() }
  })

  it('fresh manager_designer (procurement, not view-all) restricts scope to own projects even when original scope was {}', async () => {
    m.lockFreshActorForUpdate.mockResolvedValue(actor(['manager_designer']))
    m.tx.invoice.findUnique.mockResolvedValue(invoiceRow('other-manager'))
    await expect(invoices.update('inv1', { notes: 'x' }, {}, 'actor1')).rejects.toThrow('Счёт не найден')
    expect(m.tx.invoice.update).not.toHaveBeenCalled()
  })

  it('fresh supply (view-all) preserves the stricter original managerId scope', async () => {
    m.lockFreshActorForUpdate.mockResolvedValue(actor(['supply']))
    m.tx.invoice.findUnique.mockResolvedValue(invoiceRow('other-manager'))
    await expect(invoices.update('inv1', { notes: 'x' }, { managerId: 'orig-manager' }, 'actor1')).rejects.toThrow('Счёт не найден')
    expect(m.tx.invoice.update).not.toHaveBeenCalled()
  })

  it('fresh supply (view-all) with original {} can update a project managed by another user', async () => {
    m.lockFreshActorForUpdate.mockResolvedValue(actor(['supply']))
    m.tx.invoice.findUnique.mockResolvedValue(invoiceRow('other-manager'))
    await expect(invoices.update('inv1', { notes: 'ok' }, {}, 'actor1')).resolves.toMatchObject({ id: 'inv1' })
    expect(m.tx.invoice.update).toHaveBeenCalledTimes(1)
  })
})
