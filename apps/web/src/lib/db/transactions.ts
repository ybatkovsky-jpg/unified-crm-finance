import {lockFinancePosting} from './finance-posting-access'
import {isAdmin} from '@/lib/auth/permissions'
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
import { ConflictError,NotFoundError } from './errors';
import {qualifyDesignerBonusInTx} from './designer-bonus';
import {enqueueDesignerBonusReconcile,processPendingFinanceOutboxAfterCommit} from './finance-outbox';
type Tx=Prisma.TransactionClient;
export type TransactionCorrection={actorId:string;reason:string;admin:boolean};
async function lockManual(tx:Tx,id:string,correction:TransactionCorrection){
  const rows=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "Transaction" WHERE id=${id} FOR UPDATE`;
  if(!rows.length)throw new NotFoundError('Транзакция не найдена.');
  const old=await tx.transaction.findUnique({where:{id}});
  if(!old||old.deletedAt)throw new NotFoundError('Транзакция не найдена.');
  if(!correction.admin&&old.createdBy!==correction.actorId)throw new ConflictError('Недоступная операция.');
  if(old.source!=='manual'||old.invoiceId||old.paymentType||old.externalId)throw new ConflictError('Связанную транзакцию нельзя изменить.');
  await tx.$queryRaw`SELECT set_config('crm.actor_id',${correction.actorId},true),set_config('crm.correction_reason',${correction.reason},true)`;
  return old;
}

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
  async findById(id: string, scope?:Scope): Promise<Transaction | null> {
    return prisma.transaction.findFirst({
      where: { id, ...transactionWhere({},scope) },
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

    if(data.counterpartyId&&!await prisma.counterparty.findFirst({where:{id:data.counterpartyId,deletedAt:null},select:{id:true}}))throw new ConflictError('Контрагент не найден или архивирован.');
    const created=await prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      await lockFinancePosting(tx, data.createdBy);
      if(data.projectId)await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${data.projectId} FOR UPDATE`;
      const row=await tx.transaction.create({
        data:{...data,id:data.id??randomUUID(),updatedAt:data.updatedAt??new Date()},
      });
      if(row.type==='income'&&row.status==='confirmed'&&row.projectId&&!row.deletedAt&&row.createdBy){
        const at=new Date();
        await qualifyDesignerBonusInTx(tx,row.projectId,row.createdBy,at);
        await enqueueDesignerBonusReconcile(tx,{projectId:row.projectId,actorId:row.createdBy,eventKey:`manual-transaction:${row.id}:create:${row.updatedAt.getTime()}`,qualifiedAt:at});
      }
      return row;
    });
    await processPendingFinanceOutboxAfterCommit();
    return created;
  }

  /**
   * Update an existing transaction.
   */
  async update(id:string,data:TransactionUpdateInput,correction:TransactionCorrection):Promise<Transaction>{
    const result=await prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      const fresh = await lockFinancePosting(tx, correction.actorId)
      // FINAL-02: lock source/target Projects (stable id order) before taking the Transaction row lock.
      const reference=await tx.transaction.findUnique({where:{id},select:{projectId:true}});
      if(!reference)throw new NotFoundError('Транзакция не найдена.');
      const targetProject=data.projectId===undefined?reference.projectId:data.projectId===null?null:typeof data.projectId==='string'?data.projectId:reference.projectId;
      const projectIds=[...new Set([reference.projectId,targetProject].filter((x):x is string=>!!x))].sort();
      for(const projectId of projectIds)await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId} FOR UPDATE`;
      const old=await lockManual(tx,id,{...correction,admin:correction.admin && isAdmin(fresh)});
      if(old.projectId!==reference.projectId)throw new ConflictError('Привязка транзакции изменилась; повторите операцию.');
      if(data.categoryId!==undefined||data.type!==undefined){
        const cat=await tx.category.findFirst({where:{id:String(data.categoryId??old.categoryId),type:String(data.type??old.type),isActive:true},select:{id:true}});
        if(!cat)throw new ConflictError('Категория не соответствует типу операции.');
      }
      if(data.projectId!==undefined&&data.projectId!==null&&!await tx.project.findFirst({where:{id:String(data.projectId),deletedAt:null},select:{id:true}}))throw new ConflictError('Проект не найден или архивирован.');
      if(data.counterpartyId!==undefined&&data.counterpartyId!==null&&!await tx.counterparty.findFirst({where:{id:String(data.counterpartyId),deletedAt:null},select:{id:true}}))throw new ConflictError('Контрагент не найден или архивирован.');
      const updated=await tx.transaction.update({where:{id},data:{...data,updatedAt:new Date()}});
      if(updated.type==='income'&&updated.status==='confirmed'&&updated.projectId&&!updated.deletedAt&&updated.createdBy){
        await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${updated.projectId} FOR UPDATE`;
        const at=new Date();
        await qualifyDesignerBonusInTx(tx,updated.projectId,fresh.id,at);
        await enqueueDesignerBonusReconcile(tx,{projectId:updated.projectId,actorId:fresh.id,eventKey:`manual-transaction:${updated.id}:update:${updated.updatedAt.getTime()}`,qualifiedAt:at});
      }
      return updated;
    });
    await processPendingFinanceOutboxAfterCommit();
    return result;
  }
  async softDelete(id:string,correction:TransactionCorrection):Promise<Transaction>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      const fresh = await lockFinancePosting(tx, correction.actorId)
      // FINAL-02: serialize deletion of a confirmed payment with qualification under the Project lock.
      const reference=await tx.transaction.findUnique({where:{id},select:{projectId:true}});
      if(!reference)throw new NotFoundError('Транзакция не найдена.');
      if(reference.projectId)await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${reference.projectId} FOR UPDATE`;
      await lockManual(tx,id,{...correction,admin:correction.admin && isAdmin(fresh)});
      return tx.transaction.update({where:{id},data:{deletedAt:new Date(),updatedAt:new Date()}});
    });
  }
  async delete(id:string):Promise<Transaction>{
    throw new ConflictError('Физическое удаление финансовых операций запрещено: '+id);
  }
}

/** Singleton instance */
export const transactions = new TransactionRepository();
export default transactions;
