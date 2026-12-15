/**
 * CounterpartyRepository - CRUD operations for Counterparty model
 *
 * Provides typed methods for Counterparty queries with soft-delete support.
 * All errors propagate to caller for handling at API layer.
 */

import { prisma } from './prisma';
import type {
  Counterparty,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';

/**
 * Counterparty creation input type
 */
export type CounterpartyCreateInput = Omit<Prisma.CounterpartyUncheckedCreateInput, 'id' | 'updatedAt'> & Partial<Pick<Prisma.CounterpartyUncheckedCreateInput, 'id' | 'updatedAt'>>;

/**
 * Counterparty update input type
 */
export type CounterpartyUpdateInput = Prisma.CounterpartyUncheckedUpdateInput;

/**
 * Counterparty findMany params type
 */
export type CounterpartyFindManyParams = {
  where?: Prisma.CounterpartyWhereInput;
  orderBy?: Prisma.CounterpartyOrderByWithRelationInput;
  skip?: number;
  take?: number;
  include?: Prisma.CounterpartyInclude;
};

/**
 * Repository for Counterparty CRUD operations
 */
export class CounterpartyRepository {
  /**
   * Find many counterparties with optional filtering
   * Automatically filters out soft-deleted records
   */
  async findMany(params?: CounterpartyFindManyParams): Promise<Counterparty[]> {
    const { where, ...rest } = params ?? {};

    // Явная аннотация типа нужна, чтобы разорвать рекурсивный вывод типов
    // (query-extension $extends + спред локального типа → TS2321 excessive stack depth).
    const args: Prisma.CounterpartyFindManyArgs = {
      ...rest,
      where: {
        ...where,
        deletedAt: null, // Always exclude soft-deleted
      },
    };

    return prisma.counterparty.findMany(args);
  }

  /**
   * Find a single counterparty by ID
   * Returns null if not found or soft-deleted
   */
  async findUnique<I extends Prisma.CounterpartyInclude>(
    id: string,
    include?: I
  ): Promise<Prisma.CounterpartyGetPayload<{ include: I }> | null> {
    const args: Prisma.CounterpartyFindFirstArgs = {
      where: { id, deletedAt: null },
      include,
    };
    return prisma.counterparty.findFirst(args) as Promise<
      Prisma.CounterpartyGetPayload<{ include: I }> | null
    >;
  }

  /**
   * Find a counterparty by INN (dedup check)
   * Returns null if not found or soft-deleted
   */
  async findByInn(inn: string): Promise<Counterparty | null> {
    return prisma.counterparty.findFirst({
      where: { inn, deletedAt: null },
    });
  }

  /**
   * Find counterparties by type field
   * Returns filtered list excluding soft-deleted
   */
  async findByType(type: string): Promise<Counterparty[]> {
    return prisma.counterparty.findMany({
      where: { type, deletedAt: null },
    });
  }

  /**
   * Create a new counterparty
   * Generates UUID and updatedAt if not provided (schema requires these fields)
   */
  async create(data: CounterpartyCreateInput, actorId?: string): Promise<Counterparty> {
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('crm.actor_id', ${actorId ?? ''}, true)`;
      return tx.counterparty.create({
        data: { ...data, id: data.id ?? randomUUID(), updatedAt: data.updatedAt ?? new Date() },
      });
    });
  }

  /**
   * Update an existing counterparty
   * Throws Error if counterparty doesn't exist or is soft-deleted
   */
  async update(
    id: string,
    data: CounterpartyUpdateInput,
    actorId?: string,
  ): Promise<Counterparty> {
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('crm.actor_id', ${actorId ?? ''}, true)`;
      return tx.counterparty.update({ where: { id, deletedAt: null }, data: { ...data, updatedAt: new Date() } });
    });
  }

  /**
   * Soft delete a counterparty by setting deletedAt timestamp
   * Does NOT actually delete the record from database
   * Throws Error if counterparty doesn't exist or is already soft-deleted
   */
  async softDelete(id: string, actorId?: string): Promise<Counterparty> {
    return prisma.$transaction(async tx => {
      await tx.$queryRaw`SELECT set_config('crm.actor_id', ${actorId ?? ''}, true)`;
      return tx.counterparty.update({ where: { id, deletedAt: null }, data: { deletedAt: new Date(), updatedAt: new Date() } });
    });
  }

  /**
   * Count counterparties matching criteria (excluding soft-deleted)
   */
  async count(where?: Prisma.CounterpartyWhereInput): Promise<number> {
    return prisma.counterparty.count({
      where: {
        ...where,
        deletedAt: null,
      },
    });
  }

  /**
   * Check if a counterparty exists by INN (excluding soft-deleted)
   */
  async existsByInn(inn: string): Promise<boolean> {
    const count = await prisma.counterparty.count({
      where: { inn, deletedAt: null },
    });
    return count > 0;
  }
}

/**
 * Singleton instance for use across the application
 */
export const counterparties = new CounterpartyRepository();

export default counterparties;
