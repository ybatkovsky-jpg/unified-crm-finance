import { createHash } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
vi.hoisted(() => { process.env.AUTH_SECRET ??= 'warehouse-valuation-replay-test-only-secret' })
const m = vi.hoisted(() => ({
  transaction: vi.fn(), query: vi.fn(), lookup: vi.fn(), movement: vi.fn(), stock: vi.fn(), write: vi.fn(),
  session: vi.fn(), object: vi.fn(), valuation: vi.fn(), preclaim: vi.fn(),
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: { $transaction: m.transaction } }))
vi.mock('@/lib/db/inventory-valuation', () => ({
  preclaimInventoryMovement: m.preclaim,
  postInventoryIssue: vi.fn(),
  postInventoryReceipt: vi.fn(),
}))
import { warehouse } from '@/lib/db/warehouse'
const input = { type: 'out' as const, quantity: 1, bomItemId: 'b', productionId: 'p' }
const key = 'warehouse-valuation-replay-001'
const hash = createHash('sha256').update(JSON.stringify({ warehouseItemId: 'w', ...input, notes: null })).digest('hex')
const tx = {
  $queryRaw: m.query,
  inventoryValuation: { findUnique: m.valuation },
  warehouseOperationIdempotency: { findUnique: m.lookup, create: m.write },
  warehouseTransaction: { findUnique: m.movement, create: m.write },
  warehouseItem: { findUnique: m.stock, update: m.write },
}
function call() {
  return warehouse.applyTransaction('w', input, undefined, undefined, undefined, undefined, {
    actorId: 'actor', idempotencyKey: key, authorizeSession: m.session, authorizeObject: m.object,
  })
}
beforeEach(() => {
  vi.resetAllMocks()
  m.transaction.mockImplementation(async fn => fn(tx))
  m.session.mockResolvedValue(undefined)
  m.valuation.mockResolvedValue({ status: 'ACTIVE' })
  m.preclaim.mockResolvedValue({ replay: true, result: { warehouseTransactionId: 'movement' } })
  m.lookup.mockResolvedValue({ requestHash: hash, transactionId: 'movement' })
  m.movement.mockResolvedValue({ id: 'movement' })
  m.stock.mockResolvedValue({ id: 'w' })
})
describe('warehouse valuation-preclaim replay keeps live object authorization', () => {
  it('rejects replay after project access is revoked and does not disclose prior movement or write', async () => {
    m.object.mockRejectedValue(Object.assign(new Error('project access revoked'), { status: 403 }))
    await expect(call()).rejects.toMatchObject({ status: 403 })
    expect(m.preclaim).toHaveBeenCalledTimes(1)
    expect(m.object).toHaveBeenCalledTimes(1)
    expect(m.lookup).not.toHaveBeenCalled()
    expect(m.movement).not.toHaveBeenCalled()
    expect(m.write).not.toHaveBeenCalled()
  })
  it('returns the prior movement only after live object authorization succeeds', async () => {
    await expect(call()).resolves.toEqual({ item: { id: 'w' }, transaction: { id: 'movement' } })
    expect(m.object).toHaveBeenCalledTimes(1)
    expect(m.object.mock.invocationCallOrder[0]).toBeLessThan(m.movement.mock.invocationCallOrder[0])
    expect(m.write).not.toHaveBeenCalled()
  })
})
