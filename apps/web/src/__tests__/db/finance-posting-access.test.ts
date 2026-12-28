import { describe, expect, it, vi } from 'vitest'
vi.mock('@/lib/auth/session', () => ({ getSession: vi.fn(), getSessionForUpdate: vi.fn() }))
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))
import type { Prisma } from '@prisma/client'
import { PostingForbidden } from '@/lib/db/errors'
import { lockFinancePosting } from '@/lib/db/finance-posting-access'
import { freshLogisticsActor, logisticsError } from '@/lib/db/logistics-access'

function fixture(active: boolean, code: string) {
  const query = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([
    { id: 'actor', isActive: active, deletedAt: null },
  ]).mockResolvedValue([])
  const roles = vi.fn().mockResolvedValue([{ Role: { code } }])
  const tx = { $queryRaw: query, userRole: { findMany: roles } } as unknown as Prisma.TransactionClient
  return { tx, query, roles }
}

describe('finance posting access', () => {
  it('uses the exclusive period lock for accounting after checking the role', async () => {
    const { tx, query } = fixture(true, 'accountant')
    await lockFinancePosting(tx, 'actor', 'period')
    expect(query.mock.calls[3][0].join('')).toContain('pg_advisory_xact_lock(19261216,45)')
  })

  it.each(['projects', 'procurement'] as const)('rejects inactive %s writers before any domain query', async section => {
    const { tx, query } = fixture(false, 'admin')
    await expect(freshLogisticsActor(tx, 'actor', section)).rejects.toMatchObject({ status: 401 })
    expect(query).toHaveBeenCalledTimes(2)
  })
  it('locks the user and reads current roles before taking the period lock', async () => {
    const { tx, query, roles } = fixture(true, 'accountant')
    await lockFinancePosting(tx, 'actor')
    const sql = query.mock.calls.map(([parts]) => parts.join(' '))
    expect(sql[0]).toContain('crm-user-administration')
    expect(sql[1]).toMatch(/FROM "User"[\s\S]*FOR UPDATE/)
    expect(query.mock.calls[1][1]).toBe('actor')
    expect(query.mock.invocationCallOrder[1]).toBeLessThan(roles.mock.invocationCallOrder[0])
    expect(roles.mock.invocationCallOrder[0]).toBeLessThan(query.mock.invocationCallOrder[3])
    expect(sql[3]).toContain('pg_advisory_xact_lock_shared(19261216,45)')
  })

  it.each([[false, 'director'], [true, 'manager'] ] as const)('rejects active=%s role=%s before F3', async (active, role) => {
    const { tx, query } = fixture(active, role)
    await expect(lockFinancePosting(tx, 'actor')).rejects.toBeInstanceOf(PostingForbidden)
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('maps a revoked permission to HTTP 403', async () => {
    const response = logisticsError(new PostingForbidden('Нет прав'), 'posting')
    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'Forbidden', message: 'Нет прав' })
  })
})

it('allows planning but rejects deletion by an accountant under current roles', async () => {
  const { tx, query } = fixture(true, 'accountant')
  await lockFinancePosting(tx, 'actor', 'plan')
  expect(query.mock.calls[3][0].join('')).toContain('pg_advisory_xact_lock_shared')
  const denied = fixture(true, 'accountant')
  await expect(lockFinancePosting(denied.tx, 'actor', 'delete-plan')).rejects.toBeInstanceOf(PostingForbidden)
  expect(denied.query).toHaveBeenCalledTimes(2)
})
