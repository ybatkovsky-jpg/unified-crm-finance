import { describe, it, expect, vi } from 'vitest'
vi.hoisted(() => { process.env.AUTH_SECRET ??= 'production-unit-test-secret-only' })
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))
import { validateProductionIdempotencyKey, productionCreationHash } from '@/lib/db/production-integrity'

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
