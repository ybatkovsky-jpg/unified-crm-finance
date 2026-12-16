import { beforeEach, expect, it, vi } from 'vitest'
import { getSession, type SessionUser } from '@/lib/auth/session'
import { requireBomAccess } from '@/lib/auth/bom-access'

const findProject = vi.hoisted(() => vi.fn())
vi.mock('@/lib/db/prisma', () => ({ prisma: { project: { findFirst: findProject } } }))
vi.mock('@/lib/auth/session', () => ({ getSession: vi.fn() }))

const manager: SessionUser = {
  id: 'manager-1', name: 'Менеджер', email: 'manager@example.test', isActive: true, roleCodes: ['manager_designer'],
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.mocked(getSession).mockResolvedValue(manager)
  findProject.mockResolvedValue({ managerId: 'other-manager' })
})

it('проверяет владение заказом при чтении и редактировании спецификации', async () => {
  expect((await requireBomAccess({ projectId: 'project-1' }))?.status).toBe(404)
  expect((await requireBomAccess({ bomId: 'bom-1' }, 'write'))?.status).toBe(404)
  expect((await requireBomAccess({ itemId: 'item-1' }, 'write'))?.status).toBe(404)
  findProject.mockResolvedValue({ managerId: manager.id })
  expect(await requireBomAccess({ bomId: 'bom-1' }, 'write')).toBeNull()
  expect(findProject).toHaveBeenLastCalledWith({ where: { BOM: { id: 'bom-1' }, deletedAt: null, managerId: manager.id }, select: { managerId: true } })
})

it('разрешает бухгалтеру чтение и сохраняет запись за рабочими ролями', async () => {
  vi.mocked(getSession).mockResolvedValue({ ...manager, roleCodes: ['accountant'] })
  expect(await requireBomAccess({ bomId: 'bom-1' })).toBeNull()
  expect((await requireBomAccess({ bomId: 'bom-1' }, 'write'))?.status).toBe(403)

  for (const role of ['supply', 'technologist'] as const) {
    vi.mocked(getSession).mockResolvedValue({ ...manager, roleCodes: [role] })
    expect(await requireBomAccess({ itemId: 'item-1' }, 'write')).toBeNull()
    expect((await requireBomAccess({ bomId: 'bom-1' }, 'delete'))?.status).toBe(404)
  }
})

it('проверяет сессию и доступность заказа', async () => {
  vi.mocked(getSession).mockResolvedValueOnce(null)
  expect((await requireBomAccess({ projectId: 'project-1' }))?.status).toBe(401)
  expect(findProject).not.toHaveBeenCalled()
  findProject.mockResolvedValueOnce(null)
  expect((await requireBomAccess({ itemId: 'missing' }))?.status).toBe(404)
})

it('не раскрывает наличие чужой спецификации при чтении, записи и удалении', async () => {
  for (const action of ['read','write','delete'] as const) {
    findProject.mockResolvedValueOnce({ managerId: 'other-manager' })
    const foreign = await requireBomAccess({ bomId: 'foreign' }, action)
    findProject.mockResolvedValueOnce(null)
    const absent = await requireBomAccess({ bomId: 'absent' }, action)
    expect(foreign?.status).toBe(404)
    expect(absent?.status).toBe(404)
    expect(await foreign?.json()).toEqual(await absent?.json())
  }
})
it('монтажнику запрещена запись до поиска существования объекта', async () => {
  vi.mocked(getSession).mockResolvedValue({ ...manager, roleCodes: ['installer'] })
  for (const itemId of ['foreign','absent']) {
    expect((await requireBomAccess({ itemId }, 'write'))?.status).toBe(403)
  }
  expect(findProject).not.toHaveBeenCalled()
})
