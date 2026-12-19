import { describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/db/task-audit', () => ({ auditTask: vi.fn() }))
import { assignPublishedPrograms, publishProgram } from '@/lib/db/learning'

function fixture() {
  const program = { id: 'p', code: 'sales', version: 1, publishedAt: null, roleCodes: ['sales'], title: 'Sales', dueDays: 7 }
  const user = { id: 'u', isActive: true, deletedAt: null, UserRole: [{ Role: { code: 'sales' } }] }
  const raw = {
    $queryRaw: vi.fn().mockResolvedValue([]),
    learningProgram: {
      findUnique: vi.fn().mockResolvedValue(program),
      findFirst: vi.fn().mockResolvedValue(null),
      findMany: vi.fn().mockResolvedValue([{ ...program, publishedAt: new Date() }]),
      update: vi.fn().mockResolvedValue(program),
    },
    user: { findMany: vi.fn().mockResolvedValue([{ id: 'u' }]), findUnique: vi.fn().mockResolvedValue(user) },
    learningAssignment: { findUnique: vi.fn().mockResolvedValue(null), create: vi.fn().mockResolvedValue({}) },
    task: { create: vi.fn().mockResolvedValue({}) },
    notification: { create: vi.fn().mockResolvedValue({}) },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
  }
  return { raw, tx: raw as unknown as Prisma.TransactionClient, program, user }
}

describe('learning publication transaction guards', () => {
  it('takes the shared administration lock before reading a revision', async () => {
    const { raw, tx } = fixture()
    await publishProgram(tx, 'p', 'actor')
    expect(String(raw.$queryRaw.mock.calls[0][0])).toContain('crm-user-administration')
    expect(raw.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(raw.learningProgram.findUnique.mock.invocationCallOrder[0])
  })
  it('rejects a published revision and a superseded revision', async () => {
    const { raw, tx, program } = fixture()
    raw.learningProgram.findUnique.mockResolvedValueOnce({ ...program, publishedAt: new Date() })
    await expect(publishProgram(tx, 'p', 'actor')).rejects.toThrow()
    raw.learningProgram.findFirst.mockResolvedValueOnce({ id: 'newer' })
    await expect(publishProgram(tx, 'p', 'actor')).rejects.toThrow()
    expect(raw.learningProgram.update).not.toHaveBeenCalled()
  })
  it('rechecks candidate role before creating an assignment', async () => {
    const { raw, tx, user } = fixture()
    raw.user.findUnique.mockResolvedValueOnce({ ...user, UserRole: [] })
    await expect(publishProgram(tx, 'p', 'actor', 1)).rejects.toThrow()
    expect(raw.task.create).not.toHaveBeenCalled()
    expect(raw.learningAssignment.create).not.toHaveBeenCalled()
  })
  it('rejects a changed preview count', async () => {
    const { raw, tx } = fixture()
    await expect(publishProgram(tx, 'p', 'actor', 2)).rejects.toThrow()
    expect(raw.learningProgram.update).not.toHaveBeenCalled()
  })
  it('uses the same lock for automatic assignment and skips duplicates', async () => {
    const { raw, tx } = fixture()
    raw.learningAssignment.findUnique.mockResolvedValueOnce({ id: 'existing' })
    expect(await assignPublishedPrograms(tx, 'u', 'actor')).toBe(0)
    expect(String(raw.$queryRaw.mock.calls[0][0])).toContain('crm-user-administration')
    expect(raw.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(raw.user.findUnique.mock.invocationCallOrder[0])
    expect(raw.task.create).not.toHaveBeenCalled()
  })
})
