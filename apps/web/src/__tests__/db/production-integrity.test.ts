import { describe, it, expect, vi } from 'vitest'
vi.hoisted(() => { process.env.AUTH_SECRET ??= 'production-unit-test-secret-only' })
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))
import { validateProductionIdempotencyKey, productionCreationHash, validateNewProductionPartner } from '@/lib/db/production-integrity'

const command = {
  title: 'Корпус', partnerId: null, materialMode: 'our_materials', type: 'PLATE', notes: null,
  plannedStartDate: new Date('2026-12-25T00:00:00.000Z'), plannedEndDate: new Date('2027-01-10T00:00:00.000Z'),
}

describe('production creation idempotency contract', () => {
  it('requires a strong non-empty idempotency key', () => {
    expect(validateProductionIdempotencyKey('production-test-key-0001')).toBe('production-test-key-0001')
    for (const bad of ['', undefined, true, 'short', 'has spaces in idempotency key', 'x'.repeat(129)]) {
      expect(() => validateProductionIdempotencyKey(bad)).toThrow(/idempotencyKey|ключ/)
    }
  })

  it('canonical hash is stable for equal payload and differs for changed payload/project', () => {
    const a = productionCreationHash('project-1', command)
    const b = productionCreationHash('project-1', { ...command, plannedStartDate: new Date('2026-12-25T00:00:00.000Z') })
    expect(a).toBe(b)
    expect(productionCreationHash('project-2', command)).not.toBe(a)
    expect(productionCreationHash('project-1', { ...command, title: 'Другой' })).not.toBe(a)
    expect(productionCreationHash('project-1', { ...command, partnerId: 'partner-1' })).not.toBe(a)
  })
})

describe('F new production partner validation', () => {
  const findFirst = vi.fn()
  const tx = { counterparty: { findFirst } } as unknown as Parameters<typeof validateNewProductionPartner>[0]
  it('allows absent partner without lookup', async () => {
    findFirst.mockClear()
    await validateNewProductionPartner(tx, null)
    expect(findFirst).not.toHaveBeenCalled()
  })
  it.each(['', ' ', ' partner', 'partner '])('rejects malformed reference %j', async id => {
    findFirst.mockClear()
    await expect(validateNewProductionPartner(tx, id)).rejects.toThrow('Некорректный партнёр.')
    expect(findFirst).not.toHaveBeenCalled()
  })
  it('rejects missing or deleted partner', async () => {
    findFirst.mockResolvedValue(null)
    await expect(validateNewProductionPartner(tx, 'partner')).rejects.toThrow('Партнёр недоступен.')
    expect(findFirst).toHaveBeenLastCalledWith({where:{id:'partner',deletedAt:null},select:{id:true}})
  })
  it('allows existing nondeleted partner', async () => {
    findFirst.mockResolvedValue({id:'partner'})
    await expect(validateNewProductionPartner(tx, 'partner')).resolves.toBeUndefined()
  })
})
