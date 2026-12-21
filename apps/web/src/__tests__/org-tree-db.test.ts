import { randomUUID } from 'node:crypto'
import { it, expect } from 'vitest'
import { org, checkParent } from '@/lib/db/org'
import { prisma } from '@/lib/db/prisma'
import { withParents } from '@/lib/org/tree'

it('retains the ancestor chain and rejects a back edge', () => {
  const rows = [{ id: 'b', parentId: 'a' }, { id: 'a' }, { id: 'c', parentId: 'b' }, { id: 'other' }]
  expect(withParents(rows, [rows[2]]).map((r) => r.id)).toEqual(['a', 'b', 'c'])
  expect(() => checkParent(rows, 'a', 'c')).toThrow()
  expect(() => checkParent(rows, 'a', 'absent')).toThrow()
})

it.runIf(process.env.ORG_CONTROL_TEST_DB === '1')(
  'serializes competing moves and preserves profiles when moving a subtree',
  async () => {
    const actor = randomUUID()
    await prisma.user.create({
      data: {
        id: actor,
        name: 'Тест',
        email: actor + '@example.invalid',
        passwordHash: 'disabled',
        updatedAt: new Date(),
        isActive: false,
      },
    })
    const a = await org.saveDepartment(null, { name: randomUUID() })
    const b = await org.saveDepartment(null, { name: randomUUID() })
    const moved = await Promise.allSettled([
      org.saveDepartment(a.id, { parentId: b.id }),
      org.saveDepartment(b.id, { parentId: a.id }),
    ])
    expect(moved.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const movedId = moved[0].status === 'fulfilled' ? a.id : b.id
    await expect(
      org.saveDepartment(movedId, { expectedParentId: null, parentId: null }),
    ).rejects.toMatchObject({ statusCode: 409 })
    const fn = await org.saveFunction(null, { name: 'Маркетинг', result: 'Лиды' }, actor, a.id)
    const child = await org.saveFunction(
      null,
      { name: 'Сайт', parentId: fn.id, result: 'Заявки' },
      actor,
      a.id,
    )
    await prisma.functionProfile.update({
      where: { functionId: child.id },
      data: { duties: ['Проверка'], programCodes: ['A'] },
    })
    await org.saveFunction(child.id, { result: 'Заказы' }, actor)
    await expect(org.saveFunction(fn.id, { parentId: child.id }, actor)).rejects.toThrow()
    await expect(org.deleteDepartment(a.id)).rejects.toThrow()
    await expect(org.deleteFunction(fn.id)).rejects.toThrow()
    const assignment = await prisma.functionAssignment.create({
      data: { id: randomUUID(), functionId: child.id, userId: actor, role: 'head' },
    })
    const task = await prisma.task.create({
      data: {
        id: randomUUID(),
        title: 'Каталог',
        type: 'org',
        orgFunctionId: child.id,
        createdBy: actor,
        assigneeId: actor,
        updatedAt: new Date(),
      },
    })
    const target = await org.saveFunction(null, { name: 'Коммерция', result: 'Выручка' }, actor, b.id)
    await expect(org.moveFunction(fn.id, a.id, b.id, actor, child.id)).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(org.moveFunction(fn.id, a.id, b.id, actor, target.id, child.id)).rejects.toMatchObject({
      statusCode: 409,
    })
    const transferred = await org.moveFunction(fn.id, a.id, b.id, actor, target.id, null)
    expect(transferred).toMatchObject({ departmentId: b.id, parentId: target.id })
    await expect(
      org.saveFunction(fn.id, { expectedParentId: null, parentId: null }, actor),
    ).rejects.toMatchObject({ statusCode: 409 })
    await expect(
      org.saveFunction(child.id, { expectedDepartmentId: a.id, parentId: null }, actor),
    ).rejects.toMatchObject({ statusCode: 409 })
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).orgFunctionId).toBe(child.id)
    expect(
      (await prisma.functionAssignment.findUniqueOrThrow({ where: { id: assignment.id } })).functionId,
    ).toBe(child.id)
    expect(
      await prisma.orgFunction.findUnique({ where: { id: child.id }, include: { profile: true } }),
    ).toMatchObject({
      departmentId: b.id,
      parentId: fn.id,
      profile: { result: 'Заказы', duties: ['Проверка'], programCodes: ['A'] },
    })
  },
  30000,
)
