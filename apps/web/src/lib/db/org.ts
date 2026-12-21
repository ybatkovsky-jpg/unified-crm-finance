/**
 * OrgRepository — CRUD орг-структуры компании. PLAT-06.
 *
 * Иерархия: Department → OrgFunction → FunctionAssignment (User с ролью head/responsible).
 * Паттерн как TaskRepository: class-синглтон, FK-валидация, мягкое удаление,
 * ошибки из errors.ts (NotFoundError 404 / ValidationError 400 / ConflictError 409).
 *
 * Назначение: один человек может иметь несколько функций (несколько FunctionAssignment);
 * одна функция может иметь 1 head + N responsible.
 */

import { subtree, type Item } from '../org/tree'
import { prisma } from './prisma'
import type { Department, OrgFunction, FunctionAssignment, Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { NotFoundError, ValidationError, ConflictError } from './errors'

/** Роль назначения на функцию. */
export const ASSIGNMENT_ROLES = ['head', 'responsible'] as const
export type AssignmentRole = (typeof ASSIGNMENT_ROLES)[number]

export const ASSIGNMENT_ROLE_LABELS: Record<AssignmentRole, string> = {
  head: 'Руководитель',
  responsible: 'Ответственный',
}

/** Include для OrgFunction: отдел + назначения с юзерами. */
type Fields = {
  expectedParentId?: string | null
  expectedDepartmentId?: string
  name?: string
  description?: string
  parentId?: string | null
  result?: string
}

function fields(data: Fields, creating = false) {
  if (
    (creating || data.name !== undefined) &&
    (typeof data.name !== 'string' || !data.name.trim() || data.name.length > 180)
  )
    throw new ValidationError('Укажите название до 180 символов')
  if (data.description != null && (typeof data.description !== 'string' || data.description.length > 4000))
    throw new ValidationError('Проверьте описание')
  return { name: data.name?.trim(), description: data.description, updatedAt: new Date() }
}

export function checkParent(rows: Item[], id: string, parent?: string | null) {
  if (parent == null) return
  if (parent === id || subtree(rows, id).some((r) => r.id === parent))
    throw new ConflictError('Нельзя перенести ветку внутрь самой себя')
  if (!rows.some((r) => r.id === parent)) throw new ValidationError('Родитель недоступен. Обновите схему.')
}

function structure<T>(write: (tx: Prisma.TransactionClient) => Promise<T>) {
  return prisma.$transaction(async (extended) => {
    const tx = extended as unknown as Prisma.TransactionClient
    // Serialize parent checks and mutations, including cross-department moves.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(74123, 1)`
    return write(tx)
  })
}

const FUNCTION_INCLUDE = {
  profile: { select: { result: true } },
  Department: { select: { id: true, name: true } },
  FunctionAssignment: {
    include: {
      User: { select: { id: true, name: true, email: true } },
    },
  },
} as const

// ── Department ───────────────────────────────────────────────────────

export class OrgRepository {
  // ===== DEPARTMENT =====

  /** Все отделы (с функциями), кроме удалённых. */
  async findDepartments(): Promise<
    (Department & {
      OrgFunction: (OrgFunction & {
        FunctionAssignment: FunctionAssignment[]
      })[]
    })[]
  > {
    return prisma.department.findMany({
      where: { deletedAt: null },
      orderBy: { name: 'asc' },
      include: {
        OrgFunction: {
          where: { deletedAt: null },
          orderBy: { name: 'asc' },
          include: { FunctionAssignment: true },
        },
      },
    }) as any
  }

  async findDepartmentById(id: string): Promise<Department | null> {
    return prisma.department.findUnique({ where: { id } })
  }

  async saveDepartment(id: string | null, data: Fields) {
    return structure(async (tx) => {
      const rows = await tx.department.findMany({
        where: { deletedAt: null },
        select: { id: true, parentId: true },
      })
      if (id && !rows.some((d) => d.id === id)) throw new NotFoundError('Отдел не найден')
      if (
        id &&
        data.expectedParentId !== undefined &&
        rows.find((d) => d.id === id)?.parentId !== data.expectedParentId
      )
        throw new ConflictError('Подчинение отдела уже изменили. Обновите схему.')
      checkParent(rows, id ?? '', data.parentId)
      const changes = { ...fields(data, !id), parentId: data.parentId }
      if (
        changes.name &&
        (await tx.department.findFirst({ where: { name: changes.name, id: { not: id ?? '' } } }))
      )
        throw new ConflictError('Отдел с таким названием уже существует')
      return id
        ? tx.department.update({ where: { id }, data: changes })
        : tx.department.create({ data: { ...changes, name: changes.name!, id: randomUUID() } })
    })
  }

  async deleteDepartment(id: string) {
    return structure(async (tx) => {
      const row = await tx.department.findFirst({ where: { id, deletedAt: null } })
      if (!row) throw new NotFoundError('Отдел не найден')
      if (
        (await tx.department.count({ where: { parentId: id, deletedAt: null } })) ||
        (await tx.orgFunction.count({ where: { departmentId: id, deletedAt: null } }))
      )
        throw new ConflictError('Сначала перенесите подотделы и функции')
      await tx.department.update({ where: { id }, data: { deletedAt: new Date(), updatedAt: new Date() } })
    })
  }

  // ===== ORGFUNCTION =====

  /** Все функции (с отделом и назначениями), кроме удалённых. */
  async findFunctions(): Promise<
    (OrgFunction & {
      Department: { id: string; name: string }
      FunctionAssignment: (FunctionAssignment & { User: { id: string; name: string; email: string } })[]
    })[]
  > {
    const args: Prisma.OrgFunctionFindManyArgs = {
      where: { deletedAt: null },
      orderBy: [{ Department: { name: 'asc' } }, { name: 'asc' }],
      include: FUNCTION_INCLUDE,
    }
    return prisma.orgFunction.findMany(args) as any
  }

  async findFunctionById(id: string): Promise<any> {
    const args: Prisma.OrgFunctionFindUniqueArgs = {
      where: { id },
      include: FUNCTION_INCLUDE,
    }
    return prisma.orgFunction.findUnique(args)
  }

  async saveFunction(id: string | null, data: Fields, actor: string, department?: string) {
    return structure(async (tx) => {
      const fn = id ? await tx.orgFunction.findFirst({ where: { id, deletedAt: null } }) : null
      if (id && !fn) throw new NotFoundError('Функция не найдена')
      if (
        fn &&
        ((data.expectedParentId !== undefined && fn.parentId !== data.expectedParentId) ||
          (data.expectedDepartmentId !== undefined && fn.departmentId !== data.expectedDepartmentId))
      )
        throw new ConflictError('Функцию уже переместили. Обновите схему.')
      const departmentId = fn?.departmentId ?? department
      if (
        typeof departmentId !== 'string' ||
        !(await tx.department.findFirst({ where: { id: departmentId, deletedAt: null } }))
      )
        throw new ValidationError('Выберите действующий отдел')
      const rows = await tx.orgFunction.findMany({ where: { departmentId, deletedAt: null } })
      checkParent(rows, id ?? '', data.parentId)
      const changes = { ...fields(data, !id), parentId: data.parentId }
      if (
        changes.name &&
        (await tx.orgFunction.findFirst({
          where: { departmentId, name: changes.name, id: { not: id ?? '' } },
        }))
      )
        throw new ConflictError('В отделе уже есть такая функция')
      const row = id
        ? await tx.orgFunction.update({ where: { id }, data: changes })
        : await tx.orgFunction.create({
            data: { ...changes, id: randomUUID(), departmentId, name: changes.name! },
          })
      if (!id || data.result !== undefined) {
        if (typeof data.result !== 'string' || !data.result.trim() || data.result.length > 2000)
          throw new ValidationError('Укажите конечный продукт функции до 2000 символов')
        const product = { result: data.result.trim(), updatedBy: actor }
        await tx.functionProfile.upsert({
          where: { functionId: row.id },
          update: product,
          create: { functionId: row.id, ...product, duties: [], programCodes: [] },
        })
      }
      return row
    })
  }

  async moveFunction(
    id: string,
    from: string,
    to: string,
    actor: string,
    parentId: string | null = null,
    expectedParentId?: string | null,
  ) {
    if (parentId !== null && (typeof parentId !== 'string' || !parentId.trim()))
      throw new ValidationError('Выберите вышестоящую функцию')
    if (!from || !to || from === to) throw new ValidationError('Выберите другой отдел')
    return structure(async (tx) => {
      // Lock both departments in a stable order before concurrent archiving or moves.
      const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "Department"
        WHERE id IN (${from}, ${to}) AND "deletedAt" IS NULL ORDER BY id FOR UPDATE`
      if (rows.length !== 2) throw new NotFoundError('Отдел больше недоступен. Обновите схему.')
      const fn = await tx.orgFunction.findFirst({ where: { id, deletedAt: null } })
      if (!fn) throw new NotFoundError('Функция не найдена')
      if (fn.departmentId !== from || (expectedParentId !== undefined && fn.parentId !== expectedParentId))
        throw new ConflictError('Функцию уже перенесли. Обновите схему.')
      if (
        parentId &&
        !(await tx.orgFunction.findFirst({ where: { id: parentId, departmentId: to, deletedAt: null } }))
      )
        throw new ValidationError('Вышестоящая функция недоступна в выбранном отделе. Обновите схему.')
      const branch = subtree(
        await tx.orgFunction.findMany({ where: { departmentId: from, deletedAt: null } }),
        id,
      )
      if (
        await tx.orgFunction.findFirst({
          where: { departmentId: to, name: { in: branch.map((f) => f.name) } },
        })
      )
        throw new ConflictError('В выбранном отделе одно из названий уже занято. Переименуйте функцию.')
      await tx.orgFunction.updateMany({
        where: { id: { in: branch.map((f) => f.id) } },
        data: { departmentId: to, updatedAt: new Date() },
      })
      const moved = await tx.orgFunction.update({
        where: { id },
        data: { parentId, updatedAt: new Date() },
      })
      await tx.auditLog.create({
        data: {
          id: randomUUID(),
          entityType: 'org_function',
          entityId: id,
          userId: actor,
          action: 'move',
          changes: {
            from,
            to,
            ...(fn.parentId ? { fromParentId: fn.parentId } : {}),
            ...(parentId ? { parentId } : {}),
          },
        },
      })
      return moved
    })
  }

  async deleteFunction(id: string) {
    return structure(async (tx) => {
      const row = await tx.orgFunction.findFirst({
        where: { id, deletedAt: null },
        include: {
          _count: {
            select: {
              children: { where: { deletedAt: null } },
              FunctionAssignment: true,
              Task: true,
              TaskTemplate: true,
              processSteps: true,
              weeklyItems: true,
              weeklyReviews: true,
              kpiTargets: true,
            },
          },
        },
      })
      if (!row) throw new NotFoundError('Функция не найдена')
      const references = { path: ['nodes'], array_contains: [{ functionId: id }] }
      if (
        Object.values(row._count).some(Boolean) ||
        (await tx.orgProcessGraphVersion.count({ where: { graph: references } })) ||
        (await tx.orgProcessGraphDraft.count({ where: { graph: references } })) ||
        (await tx.orgProcessVersion.count({
          where: { definition: { array_contains: [{ functionId: id }] } },
        }))
      )
        throw new ConflictError('Есть подчинённые функции, назначения или связанные записи')
      await tx.orgFunction.update({ where: { id }, data: { deletedAt: new Date(), updatedAt: new Date() } })
    })
  }

  // ===== FUNCTIONASSIGNMENT =====

  /**
   * Назначить пользователя на функцию.
   * role: head (руководитель, видит все задачи функции) или responsible (исполнитель).
   * head — единственный на функцию (при назначении нового head старый снимается).
   */
  async assignUser(data: {
    functionId: string
    userId: string
    role: AssignmentRole
  }): Promise<FunctionAssignment> {
    if (!ASSIGNMENT_ROLES.includes(data.role)) {
      throw new ValidationError(`Invalid assignment role: ${data.role}`)
    }
    const fn = await prisma.orgFunction.findUnique({ where: { id: data.functionId } })
    if (!fn || fn.deletedAt) throw new NotFoundError(`Function ${data.functionId} not found`)
    const user = await prisma.user.findUnique({ where: { id: data.userId } })
    if (!user || user.deletedAt) throw new NotFoundError(`User ${data.userId} not found`)

    // head — единственный: снять предыдущего head.
    if (data.role === 'head') {
      await prisma.functionAssignment.deleteMany({
        where: { functionId: data.functionId, role: 'head' },
      })
    }

    // Если responsible-назначение этого юзера уже есть — конфликт (no-op не делаем, явная ошибка).
    const existing = await prisma.functionAssignment.findUnique({
      where: {
        functionId_userId_role: {
          functionId: data.functionId,
          userId: data.userId,
          role: data.role,
        },
      },
    })
    if (existing) {
      throw new ConflictError(`${user.name} already assigned as ${data.role} to this function`)
    }

    return prisma.functionAssignment.create({
      data: {
        id: randomUUID(),
        functionId: data.functionId,
        userId: data.userId,
        role: data.role,
      },
      include: { User: { select: { id: true, name: true, email: true } } },
    })
  }

  /** Снять назначение. */
  async unassign(id: string): Promise<void> {
    const a = await prisma.functionAssignment.findUnique({ where: { id } })
    if (!a) throw new NotFoundError(`Assignment ${id} not found`)
    await prisma.functionAssignment.delete({ where: { id } })
  }

  /**
   * Функции, в которых участвует пользователь (для RBAC-видимости задач).
   * Возвращает массив functionId с указанием роли.
   */
  async findFunctionsForUser(userId: string): Promise<{ functionId: string; role: AssignmentRole }[]> {
    const rows = await prisma.functionAssignment.findMany({
      where: { userId },
      select: { functionId: true, role: true },
    })
    return rows as { functionId: string; role: AssignmentRole }[]
  }
}

/** Singleton instance */
export const org = new OrgRepository()
export default org
