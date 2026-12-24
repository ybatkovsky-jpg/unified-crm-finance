/** Read-only production repository. All commands go through lifecycle or creation services. */

import { prisma } from './prisma';
import type {
  Production,
  ProductionStage,
  Prisma,
} from '@prisma/client';

export const STANDARD_PRODUCTION_STAGES = [
  { code: 'ZAKAZ_MATERIALOV', name: 'Заказ материалов' },
  { code: 'POSTUPLENIE', name: 'Поступление на склад' },
  { code: 'RASKROY', name: 'Раскрой' },
  { code: 'POLIROVKA', name: 'Полировка' },
  { code: 'KONTROL_KACHESTVA', name: 'Контроль качества' },
  { code: 'UPAKOVKA', name: 'Упаковка' },
  { code: 'DOSTAVKA', name: 'Доставка' },
  { code: 'MONTAZH', name: 'Монтаж' },
];

/**
 * Production creation input type
 */
export type ProductionCreateInput = Omit<Prisma.ProductionUncheckedCreateInput, 'id' | 'updatedAt'> & Partial<Pick<Prisma.ProductionUncheckedCreateInput, 'id' | 'updatedAt'>>;

/**
 * Production update input type
 */
export type ProductionUpdateInput = Prisma.ProductionUncheckedUpdateInput;

/**
 * Production findMany params type
 */
export type ProductionFindManyParams = {
  where?: Prisma.ProductionWhereInput;
  orderBy?: Prisma.ProductionOrderByWithRelationInput;
  skip?: number;
  take?: number;
  include?: Prisma.ProductionInclude;
};

/**
 * ProductionStage creation input type
 */
export type ProductionStageCreateInput = Omit<Prisma.ProductionStageUncheckedCreateInput, 'id' | 'updatedAt'> & Partial<Pick<Prisma.ProductionStageUncheckedCreateInput, 'id' | 'updatedAt'>>;

/**
 * ProductionStage update input type
 */
export type ProductionStageUpdateInput = Prisma.ProductionStageUncheckedUpdateInput;

/**
 * Repository for production queries
 */
export class ProductionRepository {
  /**
   * Find many productions with optional filtering
   * Automatically filters out soft-deleted records
   */
  async findMany(params?: ProductionFindManyParams): Promise<Production[]> {
    const { where, ...rest } = params ?? {};

    // Явная аннотация типа нужна, чтобы разорвать рекурсивный вывод типов
    // (query-extension $extends + спред локального типа → TS2321 excessive stack depth).
    const args: Prisma.ProductionFindManyArgs = {
      ...rest,
      where: {
        ...where,
        deletedAt: null, // Always exclude soft-deleted
      },
    };

    return prisma.production.findMany(args);
  }

  /**
   * Find a single production by ID
   * Returns null if not found or soft-deleted
   */
  async findUnique<I extends Prisma.ProductionInclude>(
    id: string,
    include?: I
  ): Promise<Prisma.ProductionGetPayload<{ include: I }> | null> {
    const args: Prisma.ProductionFindFirstArgs = {
      where: { id, deletedAt: null },
      include,
    };
    return prisma.production.findFirst(args) as Promise<
      Prisma.ProductionGetPayload<{ include: I }> | null
    >;
  }

  /**
   * Find productions by project ID
   */
  async findByProject(projectId: string): Promise<Production[]> {
    return this.findMany({
      where: { projectId },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Find productions by status
   */
  async findByStatus(status: string): Promise<Production[]> {
    return this.findMany({
      where: { status },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Count productions matching criteria (excluding soft-deleted)
   */
  async count(where?: Prisma.ProductionWhereInput): Promise<number> {
    return prisma.production.count({
      where: {
        ...where,
        deletedAt: null,
      },
    });
  }

  // ==================== ProductionStage methods ====================

  /**
   * Find production stages for a production
   */
  async findStages(productionId: string): Promise<ProductionStage[]> {
    return prisma.productionStage.findMany({
      where: { productionId },
      orderBy: { order: 'asc' },
    });
  }

  /**
   * Find a single production stage by ID
   */
  async findStage(id: string): Promise<ProductionStage | null> {
    return prisma.productionStage.findUnique({
      where: { id },
    });
  }

  /**
   * Find production stages by status
   */
  async findStagesByStatus(productionId: string, status: string): Promise<ProductionStage[]> {
    return prisma.productionStage.findMany({
      where: { productionId, status },
      orderBy: { order: 'asc' },
    });
  }

  /**
   * Count production stages for a production
   */
  async countStages(productionId: string): Promise<number> {
    return prisma.productionStage.count({
      where: { productionId },
    });
  }
}

/**
 * Singleton instance for use across the application
 */
export const productions = new ProductionRepository();

export default productions;
