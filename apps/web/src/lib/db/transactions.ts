/**
 * TransactionRepository — CRUD with soft-delete and rich filtering
 *
 * Provides typed methods for Transaction queries with relations to
 * Category, Project, Counterparty, and Invoice.
 * Soft-delete via deletedAt field.
 * All errors propagate to caller for handling at API layer.
 */

import { prisma } from './prisma';
import type { Transaction, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';

export type TransactionCreateInput = Omit<
  Prisma.TransactionUncheckedCreateInput,
  'id' | 'updatedAt'
> &
  Partial<Pick<Prisma.TransactionUncheckedCreateInput, 'id' | 'updatedAt'>>;

export type TransactionUpdateInput = Omit<
  Prisma.TransactionUncheckedUpdateInput,
  'id' | 'createdAt'
>;

export interface TransactionFilters {
  projectId?: string;
  categoryId?: string;
  counterpartyId?: string;
  invoiceId?: string;
  type?: string;
  status?: string;
  source?: string;
  dateFrom?: string;
  dateTo?: string;
  includeDeleted?: boolean;
}

type Scope = { managerId?: string; includeOrg?: boolean };
function transactionWhere(filters:TransactionFilters,scope?:Scope):Prisma.TransactionWhereInput {
  const project={deletedAt:null,...(scope?.managerId?{managerId:scope.managerId}:{})};
  return {
    ...(scope?.managerId||scope?.includeOrg===false?{Project:project}:{OR:[{projectId:null},{Project:project}]}),
    projectId:filters.projectId,categoryId:filters.categoryId,counterpartyId:filters.counterpartyId,invoiceId:filters.invoiceId,
    type:filters.type,status:filters.status,source:filters.source,
    ...(filters.dateFrom||filters.dateTo?{date:{gte:filters.dateFrom?new Date(filters.dateFrom):undefined,lte:filters.dateTo?new Date(filters.dateTo):undefined}}:{}),
    ...(filters.includeDeleted?{}:{deletedAt:null}),
  };
}

export class TransactionRepository {
  /**
   * Find a single non-deleted transaction by ID.
   */
  async findById(id: string): Promise<Transaction | null> {
    return prisma.transaction.findFirst({
      where: { id, deletedAt: null },
      include: {
        Category: { select: { id: true, name: true, type: true } },
        Project: { select: { id: true, name: true } },
        Counterparty: { select: { id: true, name: true } },
        Invoice: { select: { id: true, number: true } },
      },
    });
  }

  /**
   * Find transactions with filters.
   * By default excludes soft-deleted records.
   */
  async findWithFilters(
    filters: TransactionFilters,
    skip?: number,
    take?: number,
    scope?: Scope
  ): Promise<Transaction[]> {
    const where=transactionWhere(filters,scope);

    // Явная аннотация типа нужна, чтобы разорвать рекурсивный вывод типов
    // (query-extension $extends → TS2321 excessive stack depth).
    const args: Prisma.TransactionFindManyArgs = {
      where,
      include: {
        Category: { select: { id: true, name: true, type: true } },
        Project: { select: { id: true, name: true } },
        Counterparty: { select: { id: true, name: true } },
        Invoice: { select: { id: true, number: true } },
      },
      orderBy: { date: 'desc' },
      skip,
      take,
    };
    return prisma.transaction.findMany(args);
  }

  /**
   * Count transactions matching filters.
   */
  async countWithFilters(filters: TransactionFilters, scope?: Scope): Promise<number> {
    return prisma.transaction.count({where:transactionWhere(filters,scope)});
  }

  /**
   * Create a new transaction.
   * Validates: categoryId exists and is active.
   */
  async create(data: TransactionCreateInput): Promise<Transaction> {
    // Validate category exists and is active
    const category = await prisma.category.findFirst({
      where: { id: data.categoryId, isActive: true, type: data.type },
      select: { id: true },
    });
    if (!category) {
      throw new Error(
        `Category with id ${data.categoryId} not found or is inactive`
      );
    }

    // Validate project if provided
    if (data.projectId) {
      const project = await prisma.project.findUnique({
        where: { id: data.projectId, deletedAt: null },
        select: { id: true },
      });
      if (!project) {
        throw new Error(`Project with id ${data.projectId} not found`);
      }
    }

    return prisma.transaction.create({
      data: {
        ...data,
        id: data.id ?? randomUUID(),
        updatedAt: data.updatedAt ?? new Date(),
      },
    });
  }

  /**
   * Update an existing transaction.
   */
  async update(
    id: string,
    data: TransactionUpdateInput
  ): Promise<Transaction> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new Error(`Transaction with id ${id} not found`);
    }

    // Validate category if changed
    if (data.categoryId !== undefined || data.type !== undefined) {
      const category = await prisma.category.findFirst({
        where: { id: String(data.categoryId ?? existing.categoryId), isActive: true, type: String(data.type ?? existing.type) },
        select: { id: true },
      });
      if (!category) {
        throw new Error(
          `Category with id ${data.categoryId} not found or is inactive`
        );
      }
    }

    // Validate project if changed
    if (data.projectId !== undefined && data.projectId !== null) {
      const project = await prisma.project.findUnique({
        where: { id: String(data.projectId), deletedAt: null },
        select: { id: true },
      });
      if (!project) {
        throw new Error(`Project with id ${data.projectId} not found`);
      }
    }

    return prisma.transaction.update({
      where: { id },
      data: { ...data, updatedAt: new Date() },
    });
  }

  /**
   * Soft-delete: sets deletedAt = now.
   */
  async softDelete(id: string): Promise<Transaction> {
    const existing = await this.findById(id);
    if (!existing) {
      throw new Error(`Transaction with id ${id} not found`);
    }

    return prisma.transaction.update({
      where: { id },
      data: { deletedAt: new Date(), updatedAt: new Date() },
    });
  }

  /**
   * Hard-delete (admin only, use with caution).
   */
  async delete(id: string): Promise<Transaction> {
    const existing = await prisma.transaction.findUnique({
      where: { id },
    });
    if (!existing) {
      throw new Error(`Transaction with id ${id} not found`);
    }

    return prisma.transaction.delete({ where: { id } });
  }
}

/** Singleton instance */
export const transactions = new TransactionRepository();
export default transactions;
