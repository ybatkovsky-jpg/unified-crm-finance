/**
 * WarehouseRepository — items + stock transactions (S06)
 *
 * Mirrors the procurement repository pattern; reuses shared lib/db/errors.ts.
 *
 * Stock model: WarehouseItem keeps quantity (total), reservedQty, availableQty
 * (= quantity − reservedQty), minQuantity. Each mutation goes through
 * applyTransaction(), which updates the item and writes a WarehouseTransaction
 * row atomically inside prisma.$transaction, with negative-stock guards.
 *
 * Transaction types: in (приём), out (расход), reserve (резерв), release (разрезерв).
 */

import { prisma } from './prisma';
import type { WarehouseItem, WarehouseTransaction, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { lockBom } from './bom-guard';

export { NotFoundError, ValidationError } from './errors';

export type WarehouseTransactionType = 'in' | 'out' | 'reserve' | 'release';

const VALID_TYPES: WarehouseTransactionType[] = ['in', 'out', 'reserve', 'release'];

export const warehouseIssueSelect = {
  where: { type: 'out' },
  orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  select: {
    id: true, bomItemId: true, quantity: true, unitCost: true, createdAt: true,
    WarehouseItem: { select: { id: true, name: true, unit: true } },
    BOMItem: { select: { price: true } },
  },
} satisfies Prisma.Project$WarehouseTransactionArgs;

export type WarehouseItemCreateInput = {
  name: string;
  article?: string | null;
  category?: string | null;
  quantity?: number;
  reservedQty?: number;
  minQuantity?: number;
  unit?: string;
  location?: string | null;
};

export type WarehouseItemUpdateInput = {
  name?: string;
  article?: string | null;
  category?: string | null;
  minQuantity?: number;
  unit?: string;
  location?: string | null;
};

export type TransactionInput = {
  type: WarehouseTransactionType;
  quantity: number;
  bomItemId?: string;
  notes?: string;
  reservationId?: string;
  productionId?: string;
};

export type WarehouseItemWithTransactions = WarehouseItem & {
  WarehouseTransaction?: WarehouseTransaction[];
};

export class WarehouseRepository {
  // ─── Items ─────────────────────────────────────────────

  async create(data: WarehouseItemCreateInput, tx: Prisma.TransactionClient = prisma as unknown as Prisma.TransactionClient): Promise<WarehouseItem> {
    const quantity = data.quantity ?? 0;
    const reservedQty = data.reservedQty ?? 0;
    return tx.warehouseItem.create({
      data: {
        id: randomUUID(),
        name: data.name,
        article: data.article ?? null,
        category: data.category ?? null,
        quantity,
        reservedQty,
        availableQty: Math.max(0, quantity - reservedQty),
        minQuantity: data.minQuantity ?? 0,
        unit: data.unit ?? 'шт',
        location: data.location ?? null,
        updatedAt: new Date(),
      },
    });
  }

  async findById(
    id: string,
    includeTransactions = false
  ): Promise<WarehouseItemWithTransactions | null> {
    return prisma.warehouseItem.findUnique({
      where: { id },
      include: includeTransactions
        ? { WarehouseTransaction: { orderBy: { createdAt: 'desc' }, take: 50 } }
        : undefined,
    });
  }

  /** Stock cards are shared inventory, not project-owned records.
   * Scope history in SQL before ORDER/LIMIT. Legacy rows with no reliable
   * project identity and non-null trace IDs fail closed.
   */
  async findForRead(id:string, managerId?:string):Promise<WarehouseItemWithTransactions|null>{
    const projectScope:Prisma.ProjectWhereInput={deletedAt:null,...(managerId===undefined?{}:{managerId})}
    const general:Prisma.WarehouseTransactionWhereInput={
      projectId:null,bomItemId:null,purchaseRequestItemId:null,deliveryId:null,deliveryInvoiceItemId:null,reservationId:null,
    }
    const projectBound:Prisma.WarehouseTransactionWhereInput={
      Project:{is:projectScope},
      OR:[{bomItemId:null},{BOMItem:{is:{BOM:{Project:projectScope}}}}],
    }
    // Older generic movements carrying a BOM reference but no trace can
    // be attributed through the BOM itself, rather than exposed globally.
    const bomBound:Prisma.WarehouseTransactionWhereInput={
      projectId:null,purchaseRequestItemId:null,deliveryId:null,deliveryInvoiceItemId:null,reservationId:null,
      BOMItem:{is:{BOM:{Project:projectScope}}},
    }
    return prisma.warehouseItem.findUnique({where:{id},include:{WarehouseTransaction:{
      where:{OR:[general,projectBound,bomBound]},orderBy:[{createdAt:'desc'},{id:'desc'}],take:50,
    }}})
  }

  async findMany(filters: {
    search?: string;
    lowStockOnly?: boolean;
  } = {}): Promise<WarehouseItem[]> {
    const where: Prisma.WarehouseItemWhereInput = {};
    if (filters.search) {
      where.OR = [
        { name: { contains: filters.search } },
        { article: { contains: filters.search } },
      ];
    }
    const items = await prisma.warehouseItem.findMany({
      where,
      orderBy: { name: 'asc' },
    });
    if (filters.lowStockOnly) {
      return items.filter((i) => i.availableQty <= i.minQuantity);
    }
    return items;
  }

  async update(id: string, data: WarehouseItemUpdateInput): Promise<WarehouseItem> {
    return prisma.warehouseItem.update({
      where: { id },
      data: { ...data, updatedAt: new Date() },
    });
  }

  async delete(id: string): Promise<WarehouseItem> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id = ${id} FOR UPDATE`;
      const issue = await tx.warehouseTransaction.findFirst({
        where: { warehouseItemId: id, projectId: { not: null } }, select: { id: true },
      });
      if (issue) throw new ConflictError('По материалу есть списания на заказы. Удаление исказит их затраты.');
      return tx.warehouseItem.delete({ where: { id } });
    });
  }

  /** Items at or below their minimum available quantity. */
  async findLowStock(): Promise<WarehouseItem[]> {
    const items = await prisma.warehouseItem.findMany();
    return items
      .filter((i) => i.availableQty <= i.minQuantity)
      .sort((a, b) => a.availableQty - b.availableQty);
  }

  // ─── Transactions (atomic stock mutation) ──────────────

  /**
   * Apply a stock transaction atomically: update item quantities and write
   * a WarehouseTransaction row. Guards against negative available/reserved stock.
   */
  async applyTransaction(
    itemId: string,
    input: TransactionInput,
    existingTx?: Prisma.TransactionClient,
    effectiveDate?: Date,
    receipt?: { projectId: string; unitCost: number | null; purchaseRequestItemId: string },
    deliveryReceipt?: {projectId:string;deliveryId:string;invoiceItemId:string;purchaseRequestItemId?:string}
  ): Promise<{ item: WarehouseItem; transaction: WarehouseTransaction }> {
    if (!VALID_TYPES.includes(input.type)) {
      throw new ValidationError(`Invalid transaction type: ${input.type}`);
    }
    if (!Number.isFinite(input.quantity) || !(input.quantity > 0)) {
      throw new ValidationError('quantity must be positive');
    }

    if(input.productionId&&(input.type!=='out'||!input.bomItemId))throw new ValidationError('Наряд допустим только при списании по спецификации.');
    if ((receipt || deliveryReceipt) && (input.type !== 'in' || !input.bomItemId || !existingTx || (receipt && deliveryReceipt))) {
      throw new ValidationError('Некорректная трассировка прихода.');
    }
    const apply=async (tx: Prisma.TransactionClient) => {
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`;
      // Serialize all BOM-linked issues across stock cards on the same
      // BOM lock used by obligation triggers; recheck write authorization
      // inside the transaction. Production lock precedes project lock.
      let issuePart: {id:string;bomId:string}|null=null;
      if(input.type==='out'&&input.bomItemId){
        issuePart=await tx.bOMItem.findUnique({where:{id:input.bomItemId},select:{id:true,bomId:true}});
        if(!issuePart)throw new NotFoundError('Строка спецификации не найдена.');
        if(input.productionId)await tx.$queryRaw`SELECT id FROM "Production" WHERE id=${input.productionId} FOR UPDATE`;
        await lockBom(tx,issuePart.bomId);
      }
      await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id = ${itemId} FOR UPDATE`;
      const item = await tx.warehouseItem.findUnique({ where: { id: itemId } });
      if (!item) throw new NotFoundError('WarehouseItem not found');

      let { quantity, reservedQty, availableQty } = item;
      const specification = input.type === 'out' && input.bomItemId
        ? await tx.bOMItem.findUnique({
          where: { id: input.bomItemId }, select: { bomId:true, quantity:true, name:true, article:true, unit:true, price: true, BOM: { select: { projectId: true } } },
        })
        : null;
      if (input.type === 'out' && input.bomItemId && !specification) {
        throw new NotFoundError('Строка спецификации не найдена.');
      }
      if (specification && Number(specification.price) <= 0) {
        throw new ValidationError('Укажите цену за единицу в спецификации перед списанием.');
      }

      if(specification){
        if(specification.bomId!==issuePart?.bomId)throw new ConflictError('Строка спецификации изменилась.');
        if(item.unit!==specification.unit||(specification.article?item.article!==specification.article:item.name!==specification.name))
          throw new ConflictError('Складская позиция не соответствует материалу спецификации.');
        if(input.productionId){
          const production=await tx.production.findFirst({where:{id:input.productionId,projectId:specification.BOM.projectId,deletedAt:null},select:{status:true,materialMode:true,materialsReceivedAt:true}});
          if(!production)throw new NotFoundError('Наряд не найден.');
          if(!['active','completed'].includes(production.status)||production.materialMode==='partner_materials'||!production.materialsReceivedAt)
            throw new ConflictError('Наряд не готов к списанию наших материалов.');
        }
        const used=await tx.warehouseTransaction.aggregate({where:{type:'out',bomItemId:input.bomItemId},_sum:{quantity:true}});
        if((used._sum.quantity??0)+input.quantity>specification.quantity+1e-8)
          throw new ConflictError('Превышено количество по спецификации с учётом предыдущих списаний.');
      }

      const reservations=await tx.warehouseReservation.findMany({where:{warehouseItemId:itemId,remaining:{gt:0}},orderBy:{id:'asc'}});
      const addressed=reservations.reduce((sum,r)=>sum+r.remaining,0);
      if(addressed>reservedQty+1e-8)throw new ConflictError('Складской резерв требует сверки.');
      const reservation=input.reservationId?await tx.warehouseReservation.findUnique({where:{id:input.reservationId}}):null;
      if(input.reservationId&&(!reservation||reservation.warehouseItemId!==itemId||reservation.bomItemId!==input.bomItemId))throw new ConflictError('Резерв не соответствует материалу.');
      if(input.type==='reserve'&&input.bomItemId&&!reservation)throw new ValidationError('Адресный резерв создаётся вместе с заявкой.');
      if(input.type==='release'&&input.bomItemId&&!reservation)throw new ValidationError('Укажите адресный резерв.');
      if(input.type==='release'&&reservation&&input.quantity>reservation.remaining)throw new ConflictError('Резерв уже освобождён или количество превышено.');
      if(input.type==='release'&&!reservation&&input.quantity>reservedQty-addressed+1e-8)throw new ValidationError('Нельзя освобождать адресный резерв без его идентификатора.');
      if(input.type==='out'&&input.bomItemId){
        const own=reservations.filter(r=>r.bomItemId===input.bomItemId&&r.projectId===specification?.BOM.projectId);
        const usable=own.reduce((sum,r)=>sum+r.remaining,0);
        if(input.quantity>availableQty+usable)throw new ValidationError('Insufficient available stock including own reservation');
        let needed=input.quantity;
        for(const r of own){
          const used=Math.min(needed,r.remaining);
          if(used<=0)break;
          await tx.warehouseReservation.update({where:{id:r.id},data:{remaining:r.remaining-used}});
          await tx.warehouseTransaction.create({data:{id:randomUUID(),warehouseItemId:itemId,projectId:r.projectId,bomItemId:r.bomItemId,reservationId:r.id,type:'release',quantity:used,notes:'Освобождение при списании'}});
          reservedQty-=used;availableQty+=used;needed-=used;
        }
      }
      switch (input.type) {
        case 'in':
          quantity += input.quantity;
          availableQty += input.quantity;
          break;
        case 'out':
          if (availableQty < input.quantity) {
            throw new ValidationError(
              `Insufficient available stock: have ${availableQty}, need ${input.quantity}`
            );
          }
          quantity -= input.quantity;
          availableQty -= input.quantity;
          break;
        case 'reserve':
          if (availableQty < input.quantity) {
            throw new ValidationError(
              `Insufficient available stock to reserve: have ${availableQty}, need ${input.quantity}`
            );
          }
          reservedQty += input.quantity;
          availableQty -= input.quantity;
          break;
        case 'release':
          if (reservedQty < input.quantity) {
            throw new ValidationError(
              `Insufficient reserved stock to release: have ${reservedQty}, need ${input.quantity}`
            );
          }
          reservedQty -= input.quantity;
          availableQty += input.quantity;
          if(reservation)await tx.warehouseReservation.update({where:{id:reservation.id},data:{remaining:reservation.remaining-input.quantity}});
          break;
      }

      if(![quantity,reservedQty,availableQty].every(Number.isFinite)||quantity<0||reservedQty < -1e-8||availableQty < -1e-8)throw new ConflictError('Некорректный складской остаток.');
      reservedQty=Math.max(0,reservedQty);availableQty=Math.max(0,availableQty);
      const updated = await tx.warehouseItem.update({
        where: { id: itemId },
        data: { quantity, reservedQty, availableQty, updatedAt: new Date() },
      });

      const transaction = await tx.warehouseTransaction.create({
        data: {
          id: randomUUID(),
          warehouseItemId: itemId,
          bomItemId: input.bomItemId,
          projectId: deliveryReceipt?.projectId ?? receipt?.projectId ?? reservation?.projectId ?? specification?.BOM.projectId,
          reservationId: reservation?.id,
          productionId: input.productionId,
          unitCost: receipt ? receipt.unitCost : specification ? Number(specification.price) : undefined,
          purchaseRequestItemId: receipt?.purchaseRequestItemId ?? deliveryReceipt?.purchaseRequestItemId,
          deliveryId:deliveryReceipt?.deliveryId,
          deliveryInvoiceItemId:deliveryReceipt?.invoiceItemId,
          type: input.type,
          quantity: input.quantity,
          notes: input.notes,
          ...(effectiveDate?{createdAt:effectiveDate}:{}),
        },
      });

      return { item: updated, transaction };
    };
    return existingTx?apply(existingTx):prisma.$transaction(tx=>apply(tx as unknown as Prisma.TransactionClient));
  }

  /** Transaction history for an item. */
  async findTransactions(itemId: string): Promise<WarehouseTransaction[]> {
    return prisma.warehouseTransaction.findMany({
      where: { warehouseItemId: itemId },
      orderBy: { createdAt: 'desc' },
    });
  }
}

/** Singleton instance */
export const warehouse = new WarehouseRepository();
export default warehouse;
