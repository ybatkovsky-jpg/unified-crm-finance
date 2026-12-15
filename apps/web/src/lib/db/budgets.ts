import { prisma } from './prisma';
import type { Budget, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { validateBudgetBody } from './budget-validation';

export type BudgetCreateInput = { projectId?: string | null; categoryId: string; amount: number; period: string; note?: string | null };
export type BudgetUpdateInput = Partial<BudgetCreateInput>;
type Scope = { managerId?: string; includeOrg?: boolean };

function scopeWhere(scope?: Scope): Prisma.BudgetWhereInput {
  const project = { deletedAt: null, ...(scope?.managerId ? { managerId: scope.managerId } : {}) };
  return scope?.includeOrg === false || scope?.managerId
    ? { Project: project }
    : { OR: [{ projectId: null }, { Project: project }] };
}

function snapshot(row: Budget) {
  return { projectId: row.projectId, categoryId: row.categoryId, amount: Number(row.amount).toFixed(2), period: row.period, note: row.note };
}
type Tx = Prisma.TransactionClient;

async function validateLinks(tx: Tx, data: BudgetCreateInput) {
  if (data.projectId) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Project" WHERE "id" = ${data.projectId} AND "deletedAt" IS NULL FOR SHARE
    `;
    if (!rows.length) throw new ValidationError('Проект не найден или архивирован.');
  }
  const categories = await tx.$queryRaw<Array<{ id: string; type: string }>>`
    SELECT "id", "type" FROM "Category" WHERE "id" = ${data.categoryId} AND "isActive" = true FOR SHARE
  `;
  if (!categories.length) throw new ValidationError('Категория не найдена или неактивна.');
  if (!['income','expense'].includes(categories[0].type)) throw new ValidationError('Некорректный тип категории.');
}

async function audit(tx: Tx, actorId: string | undefined, action: string, id: string, before: Budget | null, after: Budget | null) {
  await tx.auditLog.create({ data: {
    id: randomUUID(), userId: actorId, entityType: 'budget', entityId: id, action,
    changes: { before: before ? snapshot(before) : null, after: after ? snapshot(after) : null },
  } });
}
async function lockedBudget(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Budget" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw new NotFoundError('Бюджет не найден.');
  const row = await tx.budget.findUnique({ where: { id } });
  if (!row) throw new NotFoundError('Бюджет не найден.');
  return row;
}
async function rejectDuplicate(tx: Tx, data: BudgetCreateInput, exclude?: string) {
  const existing = await tx.budget.findFirst({ where: { projectId: data.projectId ?? null, categoryId: data.categoryId, period: data.period, ...(exclude ? { id: { not: exclude } } : {}) }, select: { id: true } });
  if (existing) throw new ConflictError('Бюджет по этой статье и периоду уже существует.');
}

export class BudgetRepository {
  async findById(id: string, scope?: Scope): Promise<Budget | null> {
    return prisma.budget.findFirst({ where: { id, ...scopeWhere(scope) } });
  }
  async findByProject(projectId: string, filters?: { categoryId?: string; period?: string }, scope?: Scope): Promise<Budget[]> {
    const args: Prisma.BudgetFindManyArgs = {
      where: { projectId, categoryId: filters?.categoryId, period: filters?.period, ...scopeWhere(scope) },
      include: { Category: { select: { id: true, name: true, type: true } } },
      orderBy: [{ period: 'desc' }, { createdAt: 'desc' }],
    };
    return prisma.budget.findMany(args);
  }
  async findByPeriod(period: string, scope?: Scope): Promise<Budget[]> {
    const args: Prisma.BudgetFindManyArgs = {
      where: { period, ...scopeWhere(scope) },
      include: { Category: { select: { id: true, name: true, type: true } }, Project: { select: { id: true, name: true } } },
      orderBy: { createdAt: 'desc' },
    };
    return prisma.budget.findMany(args);
  }
  async findOrgByPeriod(period: string): Promise<Budget[]> {
    const args: Prisma.BudgetFindManyArgs = {
      where: { period, projectId: null },
      include: { Category: { select: { id: true, name: true, type: true } } },
      orderBy: [{ Category: { order: 'asc' } }, { createdAt: 'desc' }],
    };
    return prisma.budget.findMany(args);
  }

  async create(data: BudgetCreateInput, actorId?: string): Promise<Budget> {
    validateBudgetBody(data);
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx;
      await validateLinks(tx, data);
      await rejectDuplicate(tx, data);
      const created = await tx.budget.create({ data: {
        id: randomUUID(), projectId: data.projectId ?? null, categoryId: data.categoryId, amount: data.amount,
        period: data.period, note: data.note, updatedAt: new Date(),
      } });
      await audit(tx, actorId, 'create', created.id, null, created);
      return created;
    });
  }

  async update(id: string, data: BudgetUpdateInput, actorId?: string): Promise<Budget> {
    validateBudgetBody(data, true);
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx;
      const existing = await lockedBudget(tx, id);
      // A budget's project and organizational scope cannot be silently reassigned.
      if (data.projectId !== undefined && data.projectId !== existing.projectId) {
        throw new ConflictError('Нельзя перенести бюджет в другой проект. Создайте отдельный бюджет.');
      }
      const target = { projectId: existing.projectId, categoryId: data.categoryId ?? existing.categoryId,
        amount: data.amount ?? Number(existing.amount), period: data.period ?? existing.period, note: data.note === undefined ? existing.note : data.note };
      await validateLinks(tx, target);
      await rejectDuplicate(tx, target, id);
      const updated = await tx.budget.update({ where: { id }, data: {
        categoryId: target.categoryId, amount: target.amount, period: target.period, note: target.note, updatedAt: new Date(),
      } });
      await audit(tx, actorId, 'update', id, existing, updated);
      return updated;
    });
  }

  async delete(id: string, actorId?: string): Promise<Budget> {
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx;
      const existing = await lockedBudget(tx, id);
      const deleted = await tx.budget.delete({ where: { id } });
      await audit(tx, actorId, 'delete', id, existing, null);
      return deleted;
    });
  }
}
export const budgets = new BudgetRepository();
export default budgets;
