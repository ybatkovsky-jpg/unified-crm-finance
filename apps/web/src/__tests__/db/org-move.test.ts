import { beforeEach, describe, expect, it, vi } from 'vitest'
import { org } from '@/lib/db/org'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/db/errors'

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn(), $executeRaw: vi.fn(),
  orgFunction: { findFirst: vi.fn(), findMany: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
  auditLog: { create: vi.fn() },
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: { $transaction: (work: (db: typeof tx) => unknown) => work(tx) } }))

describe('Перенос функции', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    tx.$queryRaw.mockResolvedValue([{ id: 'a' }, { id: 'b' }])
    tx.orgFunction.findFirst.mockImplementation(async ({ where }) => where.id ? { name: 'Замер', departmentId: 'a' } : null)
    tx.orgFunction.findMany.mockResolvedValue([{ id: 'fn', name: 'Замер' }, { id: 'child', parentId: 'fn', name: 'Выезд' }])
  })
  it('сохраняет идентификатор функции и записывает автора', async () => {
    await org.moveFunction('fn', 'a', 'b', 'actor')
    expect(tx.orgFunction.update).toHaveBeenCalledWith({
      where: { id: 'fn' }, data: { parentId: null, updatedAt: expect.any(Date) },
    })
    expect(tx.orgFunction.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['fn','child'] } },
      data: { departmentId: 'b', updatedAt: expect.any(Date) },
    })
    expect(tx.auditLog.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      userId: 'actor', entityId: 'fn', changes: { from: 'a', to: 'b' },
    }) })
  })
  it('не меняет функцию при удалённом отделе, конфликте названий или устаревшей схеме', async () => {
    const move = () => org.moveFunction('fn', 'a', 'b', 'actor')
    tx.$queryRaw.mockResolvedValueOnce([{ id: 'a' }])
    await expect(move()).rejects.toThrow(NotFoundError)
    tx.orgFunction.findFirst.mockResolvedValueOnce({ departmentId: "a" }).mockResolvedValueOnce({ id: 'other' })
    await expect(move()).rejects.toThrow(ConflictError)
    tx.orgFunction.findFirst.mockResolvedValueOnce({ departmentId: 'c' })
    await expect(move()).rejects.toThrow(ConflictError)
    await expect(org.moveFunction('fn', 'a', 'a', 'actor')).rejects.toThrow(ValidationError)
    expect(tx.orgFunction.update).not.toHaveBeenCalled()
    expect(tx.auditLog.create).not.toHaveBeenCalled()
  })
})
