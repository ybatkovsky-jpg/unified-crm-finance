import { beforeEach, describe, expect, it, vi } from 'vitest'

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(),
  invoice: { findUnique: vi.fn() },
  invoiceItem: { findMany: vi.fn() },
  transaction: { aggregate: vi.fn() },
  approvalRequest: { findFirst: vi.fn(), create: vi.fn() },
  user: { findMany: vi.fn() },
  notification: { createMany: vi.fn() },
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: { $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) } }))
import { approvals } from '@/lib/db/approvals'

const input = { type: 'payment', entityId: 'invoice-1', requestedBy: 'real-user' }
const supplier = { id: 'supplier-1', name: 'Test supplier', inn: null, kpp: null, bankName: null, bankAccount: null, korAccount: null, bik: null, paymentRevision: 0, deletedAt: null }
const invoice = { id: 'invoice-1', supplierId: supplier.id, totalAmount: 1200.35, status: 'approved', paidAt: null, Project: { managerId: 'real-user', deletedAt: null } }
beforeEach(() => {
  vi.resetAllMocks()
  tx.$queryRaw.mockResolvedValueOnce([{ id: invoice.id }]).mockResolvedValue([supplier])
  tx.invoiceItem.findMany.mockResolvedValue([])
  tx.invoice.findUnique.mockResolvedValue(invoice)
  tx.transaction.aggregate.mockResolvedValue({ _sum: { amount: null } })
  tx.approvalRequest.findFirst.mockResolvedValue(null)
  tx.approvalRequest.create.mockImplementation(async ({ data }) => ({ ...data }))
  tx.user.findMany.mockResolvedValue([{ id: 'director' }])
  tx.notification.createMany.mockResolvedValue({ count: 1 })
})
describe('payment approval integrity', () => {
  it('derives the exact amount from the invoice and notifies existing approvers', async () => {
    const created = await approvals.create(input)
    expect(Number(created.amount)).toBe(1200.35)
    expect(tx.$queryRaw).toHaveBeenCalledTimes(2)
    expect(created.paymentFingerprint).toMatch(/^[a-f0-9]{64}$/)
    expect(tx.approvalRequest.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ amount: 1200.35, requestedBy: 'real-user' }) }))
    expect(tx.notification.createMany).toHaveBeenCalledWith(expect.objectContaining({ data: [expect.objectContaining({ userId: 'director' })] }))
  })
  it('accepts an exact client quote', async () => {
    await expect(approvals.create({ ...input, amount: 1200.35 })).resolves.toBeDefined()
  })
  it.each([1, 1200.34, 1200.36])('rejects stale or forged amount %s', async amount => {
    await expect(approvals.create({ ...input, amount })).rejects.toMatchObject({ statusCode: 409 })
    expect(tx.approvalRequest.create).not.toHaveBeenCalled()
  })
  it.each([0, -1, NaN, Infinity, 1.001])('rejects invalid amount %s', async amount => {
    await expect(approvals.create({ ...input, amount })).rejects.toMatchObject({ statusCode: 400 })
    expect(tx.$queryRaw).not.toHaveBeenCalled()
  })
  it('rejects unsupported approval type', async () => {
    await expect(approvals.create({ ...input, type: 'other' })).rejects.toMatchObject({ statusCode: 400 })
  })
  it('rejects nonexistent invoice', async () => {
    tx.$queryRaw.mockReset().mockResolvedValue([])
    await expect(approvals.create(input)).rejects.toMatchObject({ statusCode: 404 })
    expect(tx.approvalRequest.create).not.toHaveBeenCalled()
  })
  it('rejects another manager’s invoice', async () => {
    await expect(approvals.create({ ...input, projectManagerId: 'other' })).rejects.toMatchObject({ statusCode: 404 })
    expect(tx.approvalRequest.create).not.toHaveBeenCalled()
  })
  it('rejects deleted project', async () => {
    tx.invoice.findUnique.mockResolvedValue({ ...invoice, Project: { ...invoice.Project, deletedAt: new Date() } })
    await expect(approvals.create(input)).rejects.toMatchObject({ statusCode: 404 })
  })
  it.each(['received', 'verified', 'discrepancy'])('rejects non-approved invoice %s', async status => {
    tx.invoice.findUnique.mockResolvedValue({ ...invoice, status })
    await expect(approvals.create(input)).rejects.toMatchObject({ statusCode: 409 })
    expect(tx.approvalRequest.create).not.toHaveBeenCalled()
  })
  it('rejects zero invoice total', async () => {
    tx.invoice.findUnique.mockResolvedValue({ ...invoice, totalAmount: 0 })
    await expect(approvals.create(input)).rejects.toMatchObject({ statusCode: 400 })
  })
  it('rejects fully paid invoice', async () => {
    tx.invoice.findUnique.mockResolvedValue({ ...invoice, paidAt: new Date() })
    await expect(approvals.create(input)).rejects.toMatchObject({ statusCode: 409 })
    expect(tx.approvalRequest.create).not.toHaveBeenCalled()
  })
  it('rejects partially paid invoice', async () => {
    tx.transaction.aggregate.mockResolvedValue({ _sum: { amount: 200 } })
    await expect(approvals.create(input)).rejects.toMatchObject({ statusCode: 409 })
    expect(tx.approvalRequest.create).not.toHaveBeenCalled()
  })
  it('blocks existing pending or approved request', async () => {
    tx.approvalRequest.findFirst.mockResolvedValue({ id: 'existing' })
    await expect(approvals.create(input)).rejects.toMatchObject({ statusCode: 409 })
    expect(tx.approvalRequest.findFirst).toHaveBeenCalledWith(expect.objectContaining({
      where: { type: 'payment', entityId: invoice.id, status: { in: ['pending', 'approved'] } },
    }))
    expect(tx.approvalRequest.create).not.toHaveBeenCalled()
    expect(tx.notification.createMany).not.toHaveBeenCalled()
  })
  it('does not create fake users or notifications if no approvers exist', async () => {
    tx.user.findMany.mockResolvedValue([])
    await expect(approvals.create(input)).resolves.toBeDefined()
    expect(tx.notification.createMany).not.toHaveBeenCalled()
  })
})
