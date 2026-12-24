import { describe, expect, it, vi } from 'vitest'
import type { SessionUser } from '@/lib/auth/session'

vi.hoisted(() => { process.env.AUTH_SECRET ??= 'test-secret-for-receipt-unit-tests' })
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))

import { receivePurchaseItem } from '@/lib/db/purchase-receipt'
import { ConflictError } from '@/lib/db/errors'

const actor = { id: 'manager', roleCodes: ['manager_designer'], isActive: true } as SessionUser

describe('FIN-B.2 legacy receipt bypass', () => {
  it('legacy receivePurchaseItem is disabled and cannot write an unjournaled stock receipt', async () => {
    await expect(receivePurchaseItem('item', actor)).rejects.toBeInstanceOf(ConflictError)
    await expect(receivePurchaseItem('item', actor)).rejects.toThrow('журнал приёмок')
  })
})
