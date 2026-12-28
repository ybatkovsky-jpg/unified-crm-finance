/**
 * BOMRepository — CRUD operations for BOM and BOMItem models
 *
 * BOM has @unique projectId (1 BOM per project). BOMItem is a child with onDelete: Cascade.
 * Follows CounterpartyRepository pattern: singleton, manual UUID, manual updatedAt.
 */

import { prisma } from './prisma';
import type { BOM, BOMItem, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { lockBom,assertEditable,assertUnused } from './bom-guard';
import { ConflictError,NotFoundError } from './errors';
import type { SessionUser } from '@/lib/auth/session';
import { canAttachFile } from '@/lib/auth/crm-scope';

/**
 * BOM creation input — projectId is required, items are optional
 */
export type BOMCreateInput = {
  projectId: string;
  sourceFileId?: string;
  items?: (Omit<Prisma.BOMItemUncheckedCreateInput, 'id' | 'bomId' | 'createdAt' | 'updatedAt'> &
    Partial<Pick<Prisma.BOMItemUncheckedCreateInput, 'id' | 'updatedAt'>>)[];
};

/**
 * BOM update input
 */
export type BOMUpdateInput = Prisma.BOMUncheckedUpdateInput;

/**
 * BOMItem creation input
 */
export type BOMItemCreateInput = Omit<Prisma.BOMItemUncheckedCreateInput, 'id' | 'createdAt' | 'updatedAt'> &
  Partial<Pick<Prisma.BOMItemUncheckedCreateInput, 'id' | 'updatedAt'>>;

/**
 * BOMItem update input
 */
export type BOMItemUpdateInput = Prisma.BOMItemUncheckedUpdateInput & {
  updatedAt?: never; // updatedAt is always set by the repository
};

/**
 * RBAC-06: ownership of BOM.sourceFileId uses the existing canAttachFile policy
 * (admin OR file.uploadedBy === actor.id), evaluated inside the BOM write tx.
 * FOR SHARE on FileEntity serializes with a concurrent file delete.
 */
async function assertBomSourceFileAllowed(tx: Prisma.TransactionClient, actor: SessionUser | undefined, fileId: string) {
  if (!actor || !(await canAttachFile(actor, fileId, tx))) throw new NotFoundError('Файл не найден.');
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "FileEntity" WHERE id = ${fileId} FOR SHARE`;
  if (!rows.length) throw new NotFoundError('Файл не найден.');
}

/**
 * Repository for BOM and BOMItem CRUD operations
 */
export class BOMRepository {
  // ─── BOM CRUD ────────────────────────────────────────────

  /**
   * Create a BOM with auto-generated id, status='draft', version=1, updatedAt
   * Optionally creates nested BOMItems via the `items` field
   */
  async create(data: BOMCreateInput, actor?: SessionUser): Promise<BOM & { BOMItem?: BOMItem[] }> {
    const { items, ...bomData } = data;

    return prisma.$transaction(async extended => {
      const tx=extended as unknown as Prisma.TransactionClient;
      if (bomData.sourceFileId) await assertBomSourceFileAllowed(tx, actor, bomData.sourceFileId);
      return tx.bOM.create({
        data: {
          ...bomData,
          id: randomUUID(),
          updatedAt: new Date(),
          status: 'draft',
          version: 1,
          BOMItem: items
            ? {
                create: items.map((item, index) => ({
                  ...item,
                  unit: item.unit?.trim() || undefined,
                  id: item.id ?? randomUUID(),
                  rowNumber: item.rowNumber ?? index + 1,
                  updatedAt: item.updatedAt ?? new Date(),
                })),
              }
            : undefined,
        },
        include: { BOMItem: true },
      });
    }, { isolationLevel: 'ReadCommitted' });
  }

  /**
   * Find a BOM by ID, optionally including its items
   */
  async findById(
    id: string,
    includeItems = false
  ): Promise<(BOM & { BOMItem?: BOMItem[] }) | null> {
    return prisma.bOM.findUnique({
      where: { id },
      include: { BOMItem: includeItems },
    });
  }

  /**
   * Find a BOM by projectId (1-to-1), optionally including its items
   */
  async findByProjectId(
    projectId: string,
    includeItems = false
  ): Promise<(BOM & { BOMItem?: BOMItem[] }) | null> {
    return prisma.bOM.findUnique({
      where: { projectId },
      include: { BOMItem: includeItems },
    });
  }

  /**
   * Update BOM fields. Always sets updatedAt to now.
   */
  async update(id:string,data:BOMUpdateInput,actor?:SessionUser):Promise<BOM>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const row=await lockBom(tx,id);
      if(data.status!==undefined)throw new ConflictError('Используйте блокировку или разблокировку спецификации.');
      await assertEditable(tx,row);
      if(data.sourceFileId!==undefined && data.sourceFileId!==null){
        if(typeof data.sourceFileId!=='string')throw new NotFoundError('Файл не найден.');
        await assertBomSourceFileAllowed(tx,actor,data.sourceFileId);
      }
      return tx.bOM.update({where:{id},data:{sourceFileId:data.sourceFileId,updatedAt:new Date()}});
    },{isolationLevel:'ReadCommitted'});
  }

  /**
   * Hard-delete a BOM (cascades to BOMItems)
   */
  async delete(id:string):Promise<BOM>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await assertEditable(tx,await lockBom(tx,id,'delete'));
      return tx.bOM.delete({where:{id}});
    },{isolationLevel:'ReadCommitted'});
  }

  /**
   * Lock a BOM by setting status='locked'
   */
  async lock(id:string):Promise<BOM>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const row=await lockBom(tx,id);
      
      if(row.status==='locked')return row;
      if(row.status!=='draft')throw new ConflictError('Недопустимый статус спецификации.');
      return tx.bOM.update({where:{id},data:{status:'locked',updatedAt:new Date()}});
    },{isolationLevel:'ReadCommitted'});
  }

  /**
   * Unlock a BOM by setting status='draft'
   */
  async unlock(id:string):Promise<BOM>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const row=await lockBom(tx,id);
      await assertUnused(tx,id);
      if(row.status==='draft')return row;
      if(row.status!=='locked')throw new ConflictError('Недопустимый статус спецификации.');
      return tx.bOM.update({where:{id},data:{status:'draft',updatedAt:new Date()}});
    },{isolationLevel:'ReadCommitted'});
  }

  // ─── BOMItem CRUD ────────────────────────────────────────

  /**
   * Create a single BOMItem
   */
  async createItem(data:BOMItemCreateInput):Promise<BOMItem>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await assertEditable(tx,await lockBom(tx,data.bomId));
      return tx.bOMItem.create({data:{...data,id:data.id??randomUUID(),updatedAt:data.updatedAt??new Date()}});
    },{isolationLevel:'ReadCommitted'});
  }

  /**
   * Find all BOMItems for a given BOM, ordered by rowNumber
   */
  async findItemsByBomId(bomId: string): Promise<BOMItem[]> {
    // Явная аннотация типа нужна, чтобы разорвать рекурсивный вывод типов
    // (query-extension $extends → TS2321 excessive stack depth).
    const args: Prisma.BOMItemFindManyArgs = {
      where: { bomId },
      orderBy: { rowNumber: 'asc' },
    };
    return prisma.bOMItem.findMany(args);
  }

  /**
   * Update a BOMItem. Always sets updatedAt to now.
   */
  async updateItem(id:string,data:BOMItemUpdateInput):Promise<BOMItem>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const item=await tx.bOMItem.findUnique({where:{id}});
      if(!item)throw new NotFoundError('Строка спецификации не найдена.');
      await assertEditable(tx,await lockBom(tx,item.bomId));
      if(!await tx.bOMItem.findUnique({where:{id}}))throw new NotFoundError('Строка спецификации не найдена.');
      if(data.bomId!==undefined||data.id!==undefined)throw new ConflictError('Нельзя изменить идентификатор строки или спецификации.');
      return tx.bOMItem.update({where:{id},data:{...data,updatedAt:new Date()}});
    },{isolationLevel:'ReadCommitted'});
  }

  /**
   * Delete a single BOMItem
   */
  async deleteItem(id:string):Promise<BOMItem>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const item=await tx.bOMItem.findUnique({where:{id}});
      if(!item)throw new NotFoundError('Строка спецификации не найдена.');
      await assertEditable(tx,await lockBom(tx,item.bomId));
      if(!await tx.bOMItem.findUnique({where:{id}}))throw new NotFoundError('Строка спецификации не найдена.');
      
      return tx.bOMItem.delete({where:{id}});
    },{isolationLevel:'ReadCommitted'});
  }

  /**
   * Bulk-create BOMItems for a BOM.
   * Returns the count of created items.
   */
  async bulkCreateItems(
    bomId: string,
    items: (Omit<BOMItemCreateInput, 'bomId'> &
      Partial<Pick<BOMItemCreateInput, 'id' | 'updatedAt'>>)[]
  ): Promise<number> {
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
    await assertEditable(tx,await lockBom(tx,bomId));
    const result = await tx.bOMItem.createMany({
      data: items.map((item, index) => ({
        ...item,
        id: item.id ?? randomUUID(),
        bomId,
        rowNumber: item.rowNumber ?? index + 1,
        updatedAt: item.updatedAt ?? new Date(),
      })),
    });
    return result.count;
    },{isolationLevel:'ReadCommitted'});
  }
}

/**
 * Singleton instance for use across the application
 */
export const bom = new BOMRepository();

export default bom;
