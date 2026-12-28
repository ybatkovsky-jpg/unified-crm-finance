import {lockFinancialWriter} from './financial-lock-order'
/**
 * InvoiceRepository — CRUD + manual reconciliation + status machine (S04 MVP)
 *
 * Mirrors BOMRepository / PurchaseRequestRepository: singleton, manual UUID, manual updatedAt.
 * Invoice is supplier+project scoped; InvoiceItem is a child with onDelete: Cascade.
 *
 * Reconciliation model: each InvoiceItem can be linked to a BOMItem via `bomItemId`
 * with `isMatch`/`mismatchReason`. recomputeStatus() flips the invoice to
 * `verified` (all matched) or `discrepancy` (any mismatch). approve() → `approved`.
 *
 * AI parsing / IMAP / fuzzy matching (PROC-20/21/22) are deferred — this is the
 * manual path (PROC-24/26/27/25).
 */

import { prisma } from './prisma';
import type {
  Invoice,
  InvoiceItem,
  BOMItem,
  Counterparty,
  Project,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { invoicePaymentReadiness } from './payment-fingerprint';
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor';
import { hasSection, canViewAllProjects } from '@/lib/auth/roles';
import { isAdminOrDirector } from '@/lib/auth/permissions';
import { FinanceForbiddenError } from './finance-liability';
import type { SessionUser } from '@/lib/auth/session';

export { NotFoundError, ValidationError, ConflictError } from './errors';

export type InvoiceStatus = 'received' | 'verified' | 'discrepancy' | 'approved';

const VALID_STATUSES: InvoiceStatus[] = ['received', 'verified', 'discrepancy', 'approved'];

export type InvoiceItemCreateInput = {
  bomItemId?: string | null;
  name: string;
  quantity: number;
  price?: number;
  isMatch?: boolean;
  mismatchReason?: string | null;
};

export type InvoiceCreateInput = {
  projectId: string;
  supplierId: string;
  purchaseRequestId?: string;
  number?: string;
  invoiceNumber?: string;
  totalAmount?: number;
  dueDate?: Date;
  notes?: string;
  sourceFileId?: string;
  items?: InvoiceItemCreateInput[];
};

export type InvoiceUpdateInput = Omit<
  Prisma.InvoiceUncheckedUpdateInput,
  'updatedAt' | 'status' | 'totalAmount' | 'paidAt'
> & {
  updatedAt?: never;
};

/** Invoice with optional relations (findById/findMany include paths). */
export type InvoiceWithRelations = Invoice & {
  Counterparty?: Counterparty | null;
  Project?: Project | null;
  InvoiceItem?: (InvoiceItem & { BOMItem?: BOMItem | null })[];
};

// Same row lock as approval creation, decision, payment and bank matching.
type InvoiceTx = Prisma.TransactionClient;
type InvoiceScope = { managerId?: string };

async function lockInvoice(tx: InvoiceTx, id: string, scope?: InvoiceScope) {
  const locked = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE
  `;
  if (!locked.length) throw new NotFoundError('Счёт не найден.');
  const invoice = await tx.invoice.findUnique({
    where: { id }, include: { Project: { select: { managerId: true, deletedAt: true } } },
  });
  if (!invoice || invoice.Project.deletedAt ||
      (scope?.managerId !== undefined && invoice.Project.managerId !== scope.managerId)) {
    throw new NotFoundError('Счёт не найден.');
  }
  return invoice;
}

async function assertUnpaid(tx: InvoiceTx, invoice: Invoice) {
  if (invoice.paidAt || await tx.transaction.findFirst({
    where: { invoiceId: invoice.id, deletedAt: null },
    select: { id: true },
  })) throw new ConflictError('Счёт связан с финансовыми операциями и не может быть изменён.');
}

async function assertEditable(tx: InvoiceTx, invoice: Invoice) {
  if (!['received', 'verified', 'discrepancy'].includes(invoice.status)) {
    throw new ConflictError('Счёт заблокирован. Требуется отзыв согласования.');
  }
  await assertUnpaid(tx, invoice);
  if (await tx.cashFlowPayment.findFirst({ where: { invoiceId: invoice.id, status: { in: ['planned','scheduled'] } }, select: { id: true } })) throw new ConflictError('Перед изменением счёта отмените связанный план оплаты.');
  if (await tx.approvalRequest.findFirst({
    where: { type: 'payment', entityId: invoice.id, status: { in: ['pending', 'approved'] } },
    select: { id: true },
  })) throw new ConflictError('Есть действующее согласование.');
}

// REL-03-FINAL-HARDENING (SEC102): fresh U0/U1 re-check for invoice mutations.
async function freshInvoiceActor(tx: InvoiceTx, actorId: string, directorOnly = false): Promise<SessionUser> {
  const fresh = await lockFreshActorForUpdate(tx as unknown as Prisma.TransactionClient, actorId);
  if (!fresh) throw new FinanceForbiddenError('Недостаточно полномочий.');
  if (directorOnly) {
    if (!isAdminOrDirector(fresh)) throw new FinanceForbiddenError('Недостаточно полномочий.');
    return fresh;
  }
  if (!hasSection(fresh.roleCodes, 'procurement')) throw new FinanceForbiddenError('Недостаточно полномочий.');
  return fresh;
}

/**
 * R3-CLOSE-01: project scope is recomputed from fresh roles inside the transaction.
 * The effective scope is the stricter of: fresh view-all right vs. the original
 * request scope (an original managerId restriction is always preserved).
 */
function effectiveInvoiceScope(scope: InvoiceScope | undefined, fresh: SessionUser): InvoiceScope {
  const originalOwner = scope?.managerId;
  const restricted = !canViewAllProjects(fresh.roleCodes) || originalOwner !== undefined;
  if (!restricted) return { ...(scope ?? {}) };
  return { ...(scope ?? {}), managerId: originalOwner ?? fresh.id };
}

async function editInvoice<T>(id: string, scope: InvoiceScope | undefined, fn: (tx: InvoiceTx, invoice: Invoice) => Promise<T>, actorId?: string, directorOnly = false): Promise<T> {
  return prisma.$transaction(async extended => {
    const tx = extended as unknown as InvoiceTx;
    let effectiveScope = scope;
    if (actorId !== undefined) {
      const fresh = await freshInvoiceActor(tx, actorId, directorOnly);
      effectiveScope = effectiveInvoiceScope(scope, fresh);
    }
    await lockFinancialWriter(tx)
    const invoice = await lockInvoice(tx, id, effectiveScope);
    await assertEditable(tx, invoice);
    return fn(tx, invoice);
  });
}

async function editItem<T>(id: string, scope: InvoiceScope | undefined, fn: (tx: InvoiceTx, item: InvoiceItem) => Promise<T>, actorId?: string, directorOnly = false): Promise<T> {
  const parent = await prisma.invoiceItem.findUnique({ where: { id }, select: { invoiceId: true } });
  if (!parent) throw new NotFoundError('Позиция счёта не найдена.');
  return editInvoice(parent.invoiceId, scope, async tx => {
    const item = await tx.invoiceItem.findFirst({ where: { id, invoiceId: parent.invoiceId } });
    if (!item) throw new NotFoundError('Позиция счёта не найдена.');
    return fn(tx, item);
  }, actorId, directorOnly);
}

// Linked procurement receipts always map by explicit BOMItem ids. FIN-B.2
// permits several approved invoices (and their deliveries) to cover the
// non-received remainder of one request; no inferred links are allowed.
async function linkedPurchaseLines(tx:InvoiceTx, link:{purchaseRequestId?:string|null;projectId:string;supplierId:string}){
  if(!link.purchaseRequestId)return null;
  await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${link.purchaseRequestId} FOR UPDATE`;
  const request=await tx.purchaseRequest.findFirst({where:{id:link.purchaseRequestId,projectId:link.projectId,supplierId:link.supplierId},include:{PurchaseRequestItem:true}});
  if(!request)throw new NotFoundError('Заявка на закупку этого проекта и поставщика не найдена.');
  if(!['sent','responded','partial'].includes(request.status)||!request.PurchaseRequestItem.length||
     new Set(request.PurchaseRequestItem.map(item=>item.bomItemId)).size!==request.PurchaseRequestItem.length)
    throw new ConflictError('Заявка не готова к однозначному сопоставлению счёта.');
  if(!request.PurchaseRequestItem.some(item=>item.itemStatus!=='received'&&item.receivedQuantityMicros<orderedQuantityMicros(item.quantity)))
    throw new ConflictError('Заявка уже полностью получена.');
  return request.PurchaseRequestItem;
}

function orderedQuantityMicros(quantity:number){
  const micros=Math.round(quantity*1_000_000);
  if(!Number.isSafeInteger(micros)||micros/1_000_000!==quantity)throw new ValidationError('Некорректное количество в заявке для приёмки.');
  return BigInt(micros);
}

function invoiceLineMicros(quantity:number){
  const micros=Math.round(quantity*1_000_000);
  if(!Number.isFinite(quantity)||quantity<=0||!Number.isSafeInteger(micros)||micros/1_000_000!==quantity)throw new ValidationError('Количество позиции счёта должно быть положительным с точностью до 6 знаков.');
  return BigInt(micros);
}

function coversPurchase(items:InvoiceItem[], lines:{bomItemId:string;quantity:number;itemStatus:string;receivedQuantityMicros:bigint}[]){
  if(!items.length)return false;
  const seen=new Set<string>();
  return items.every(item=>{
    if(!item.isMatch||!item.bomItemId||seen.has(item.bomItemId))return false;
    seen.add(item.bomItemId);
    const line=lines.find(line=>line.bomItemId===item.bomItemId);
    if(!line||line.itemStatus==='received')return false;
    try{
      const qty=invoiceLineMicros(item.quantity);
      return qty>0n&&qty<=orderedQuantityMicros(line.quantity)-line.receivedQuantityMicros;
    }catch{return false;}
  });
}

export class InvoiceRepository {
  // ─── CRUD ───────────────────────────────────────────────

  async create(data: InvoiceCreateInput, scope?: InvoiceScope, actorId?: string): Promise<Invoice & { InvoiceItem?: InvoiceItem[] }> {
    const { items, ...invoiceData } = data;
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as InvoiceTx;
    let effectiveScope = scope;
    if (actorId !== undefined) {
      const fresh = await freshInvoiceActor(tx, actorId);
      effectiveScope = effectiveInvoiceScope(scope, fresh);
    }
    await lockFinancialWriter(tx)
      if(data.purchaseRequestId)await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,401)`;
      const project = await tx.$queryRaw<Array<{managerId:string|null}>>`SELECT "managerId" FROM "Project" WHERE "id"=${data.projectId} AND "deletedAt" IS NULL FOR SHARE`;
      if (!project.length || (effectiveScope?.managerId !== undefined && project[0].managerId !== effectiveScope.managerId)) throw new NotFoundError('Проект не найден.');
      const supplier = await tx.$queryRaw<Array<{id:string}>>`SELECT "id" FROM "Counterparty" WHERE "id"=${data.supplierId} AND "deletedAt" IS NULL FOR SHARE`;
      if (!supplier.length) throw new ValidationError('Поставщик не найден.');
      if(data.purchaseRequestId){
        await linkedPurchaseLines(tx,data);
      }
      const total = items?.length ? items.reduce((sum,item)=>sum+Math.round(item.quantity*Number(item.price??0)*100),0)/100 : invoiceData.totalAmount ?? 0;
      if (!Number.isFinite(total)||total<0||total>9999999999999.99) throw new ValidationError('Некорректная сумма счёта.');
      return tx.invoice.create({ data:{
        ...invoiceData,totalAmount:total,id:randomUUID(),number:invoiceData.number??generateInvoiceNumber(),status:'received',updatedAt:new Date(),
        InvoiceItem:items?{create:items.map(item=>({id:randomUUID(),name:item.name,quantity:item.quantity,price:item.price??0,isMatch:false}))}:undefined,
      },include:{InvoiceItem:true} });
    });
  }

  async findById(id: string, include = false): Promise<InvoiceWithRelations | null> {
    return prisma.invoice.findUnique({
      where: { id },
      include: include
        ? {
            InvoiceItem: { include: { BOMItem: true } },
            Counterparty: true,
            Project: true,
          }
        : undefined,
    });
  }

  async findMany(filters: {
    projectId?: string;
    supplierId?: string;
    purchaseRequestId?: string;
    status?: InvoiceStatus | string;
  } = {}, scope?: InvoiceScope): Promise<InvoiceWithRelations[]> {
    // Явная аннотация типа нужна, чтобы разорвать рекурсивный вывод типов
    // (query-extension $extends + спред локального типа → TS2321 excessive stack depth).
    const args: Prisma.InvoiceFindManyArgs = {
      where: {
        projectId: filters.projectId,
        supplierId: filters.supplierId,
        purchaseRequestId: filters.purchaseRequestId,
        status: filters.status,
        Project: { deletedAt: null, ...(scope?.managerId ? { managerId: scope.managerId } : {}) },
      },
      orderBy: { createdAt: 'desc' },
      include: { Counterparty: true, Project: true },
    };
    return prisma.invoice.findMany(args) as Promise<InvoiceWithRelations[]>;
  }

  async update(id: string, data: InvoiceUpdateInput, scope?: InvoiceScope, actorId?: string): Promise<Invoice> {
    return editInvoice(id, scope, async (tx, invoice) => {
      if (data.supplierId !== undefined) {
        if(invoice.purchaseRequestId && data.supplierId!==invoice.supplierId)throw new ConflictError('Счёт связан с заявкой другого поставщика.');
        if (typeof data.supplierId !== 'string' || !await tx.counterparty.findFirst({ where: { id: data.supplierId, deletedAt: null }, select: { id: true } })) {
          throw new ValidationError('Поставщик не найден.');
        }
      }
      return tx.invoice.update({
        where: { id },
        data: { number: data.number, invoiceNumber: data.invoiceNumber, supplierId: data.supplierId,
          dueDate: data.dueDate, notes: data.notes, status: 'received', updatedAt: new Date() },
      });
    }, actorId);
  }

  async delete(id: string, scope?: InvoiceScope, actorId?: string): Promise<Invoice> {
    return editInvoice(id, scope, async tx => {
      if (await tx.approvalRequest.findFirst({ where: { type: 'payment', entityId: id }, select: { id: true } })) {
        throw new ConflictError('Нельзя удалить счёт с историей согласований.');
      }
      return tx.invoice.delete({ where: { id } });
    }, actorId);
  }

  async recomputeTotal(id: string, scope?: InvoiceScope, actorId?: string): Promise<Invoice> {
    return editInvoice(id, scope, async tx => {
      const items = await tx.invoiceItem.findMany({ where: { invoiceId: id } });
      const total = items.reduce((sum, it) => sum + (it.quantity || 0) * Number(it.price || 0), 0);
      return tx.invoice.update({ where: { id }, data: { totalAmount: total, status: 'received', updatedAt: new Date() } });
    }, actorId);
  }

  async matchItem(invoiceItemId: string, bomItemId: string, scope?: InvoiceScope, actorId?: string): Promise<InvoiceItem> {
    return editItem(invoiceItemId, scope, async (tx, item) => {
      const invoice = await tx.invoice.findUniqueOrThrow({ where: { id: item.invoiceId } });
      const bomItem = await tx.bOMItem.findFirst({ where: { id: bomItemId, BOM: { projectId: invoice.projectId } } });
      if (!bomItem) throw new NotFoundError('Позиция спецификации этого проекта не найдена.');
      const lines=await linkedPurchaseLines(tx,invoice);
      if(lines){
        const line=lines.find(line=>line.bomItemId===bomItemId);
        if(!line)throw new NotFoundError('Позиция спецификации этой заявки не найдена.');
        if(line.itemStatus==='received')throw new ConflictError('Позиция заявки уже получена.');
        if(invoiceLineMicros(item.quantity)>orderedQuantityMicros(line.quantity)-line.receivedQuantityMicros)
          throw new ConflictError('Количество счёта превышает неполученный остаток заявки.');
        if(await tx.invoiceItem.findFirst({where:{invoiceId:invoice.id,bomItemId,id:{not:item.id}},select:{id:true}}))
          throw new ConflictError('Позиция заявки уже сопоставлена.');
      }
      return tx.invoiceItem.update({ where: { id: item.id }, data: { bomItemId, isMatch: true, mismatchReason: null } });
    }, actorId);
  }

  async unmatchItem(invoiceItemId: string, scope?: InvoiceScope, actorId?: string): Promise<InvoiceItem> {
    return editItem(invoiceItemId, scope, async (tx, item) => {
      await tx.invoice.update({ where: { id: item.invoiceId }, data: { status: 'received', updatedAt: new Date() } });
      return tx.invoiceItem.update({ where: { id: item.id }, data: { bomItemId: null, isMatch: false, mismatchReason: null } });
    }, actorId);
  }

  async setMismatch(invoiceItemId: string, reason: string, scope?: InvoiceScope, actorId?: string): Promise<InvoiceItem> {
    return editItem(invoiceItemId, scope, async (tx, item) => {
      await tx.invoice.update({ where: { id: item.invoiceId }, data: { status: 'received', updatedAt: new Date() } });
      return tx.invoiceItem.update({ where: { id: item.id }, data: { isMatch: false, mismatchReason: reason } });
    }, actorId);
  }

  async recomputeStatus(id: string, scope?: InvoiceScope, actorId?: string): Promise<Invoice> {
    return editInvoice(id, scope, async (tx,invoice) => {
      const items = await tx.invoiceItem.findMany({ where: { invoiceId: id } });
      if (!items.length) throw new ValidationError('Cannot reconcile an invoice with no items');
      const lines=await linkedPurchaseLines(tx,invoice);
      const status = (lines?coversPurchase(items,lines):items.every(it => it.isMatch)) ? 'verified' : 'discrepancy';
      return tx.invoice.update({ where: { id }, data: { status, updatedAt: new Date() } });
    }, actorId);
  }

  async getPaymentReadiness(id:string,scope?:InvoiceScope) {
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as InvoiceTx;
      const invoice=await lockInvoice(tx,id,scope);
      return invoicePaymentReadiness(tx,invoice);
    });
  }

  async approve(id: string, actorId?:string, scope?: InvoiceScope): Promise<Invoice> {
    return editInvoice(id, scope, async (tx, invoice) => {
      if (!['verified', 'discrepancy'].includes(invoice.status)) throw new ValidationError('Can only approve verified/discrepancy invoices');
      const items = await tx.invoiceItem.findMany({ where: { invoiceId: id } });
      const lines=await linkedPurchaseLines(tx,invoice);
      if(lines&&!coversPurchase(items,lines))throw new ConflictError('Счёт не соответствует неполученному количеству заявки.');
      const total = items.length ? Math.round(items.reduce((sum, it) => sum + it.quantity * Number(it.price), 0) * 100) / 100 : Number(invoice.totalAmount);
      if (!Number.isFinite(total) || total <= 0) throw new ValidationError('Сумма счёта должна быть положительной.');
      const now=new Date();
      const approved=await tx.invoice.update({ where: { id }, data: { totalAmount: total, status: 'approved', updatedAt: now } });
      if(actorId)await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'invoice',entityId:id,action:'approve_reconciliation',changes:{from:invoice.status,to:'approved',beforeAmount:Number(invoice.totalAmount),amount:total},createdAt:now}});
      return approved;
    }, actorId, true);
  }

  async transitionStatus(id: string, status: InvoiceStatus, scope?: InvoiceScope, actorId?: string): Promise<Invoice> {
    if (!VALID_STATUSES.includes(status) || status === 'approved') throw new ValidationError('Используйте отдельное одобрение счёта.');
    return editInvoice(id, scope, async tx => tx.invoice.update({ where: { id }, data: { status, updatedAt: new Date() } }), actorId);
  }

  async reopen(id: string, userId: string, reason: string): Promise<Invoice> {
    if (typeof reason !== 'string' || !reason.trim() || reason.length > 1000) throw new ValidationError('Укажите причину отзыва (до 1000 символов).');
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as InvoiceTx;
    const fresh = await freshInvoiceActor(tx, userId, true)
    await lockFinancialWriter(tx)
      const invoice = await lockInvoice(tx, id, effectiveInvoiceScope(undefined, fresh));
      if (invoice.status !== 'approved') throw new ConflictError('Счёт не одобрен.');
      await assertUnpaid(tx, invoice);
      const active = await tx.approvalRequest.findMany({
        where: { type: 'payment', entityId: id, status: { in: ['pending', 'approved'] } },
        select: { id: true, status: true },
      });
      await tx.approvalRequest.updateMany({
        where: { type: 'payment', entityId: id, status: { in: ['pending', 'approved'] } },
        data: { status: 'revoked' },
      });
      await tx.auditLog.create({ data: {
        id: randomUUID(), userId, entityType: 'invoice', entityId: id, action: 'reopen',
        changes: { from: invoice.status, to: 'received', approvals: active, reason: reason.trim() },
      } });
      return tx.invoice.update({ where: { id }, data: { status: 'received', updatedAt: new Date() } });
    });
  }

  async addItem(invoiceId: string, item: InvoiceItemCreateInput, scope?: InvoiceScope, actorId?: string): Promise<InvoiceItem> {
    return editInvoice(invoiceId, scope, async tx => {
      await tx.invoice.update({ where: { id: invoiceId }, data: { status: 'received', updatedAt: new Date() } });
      return tx.invoiceItem.create({ data: { name: item.name, quantity: item.quantity, price: item.price, id: randomUUID(), invoiceId } });
    }, actorId);
  }

  async findItems(invoiceId: string): Promise<(InvoiceItem & { BOMItem?: BOMItem | null })[]> {
    return prisma.invoiceItem.findMany({
      where: { invoiceId },
      include: { BOMItem: true },
    });
  }

  async updateItem(
    id: string,
    data: Partial<Omit<InvoiceItemCreateInput, 'name'>> & { name?: string },
    scope?: InvoiceScope,
    actorId?: string,
  ): Promise<InvoiceItem> {
    return editItem(id, scope, async (tx, item) => {
      await tx.invoice.update({ where: { id: item.invoiceId }, data: { status: 'received', updatedAt: new Date() } });
      return tx.invoiceItem.update({ where: { id }, data: { name: data.name, quantity: data.quantity, price: data.price, isMatch: false } });
    }, actorId);
  }

  async removeItem(id: string, scope?: InvoiceScope, actorId?: string): Promise<InvoiceItem> {
    return editItem(id, scope, async (tx, item) => {
      await tx.invoice.update({ where: { id: item.invoiceId }, data: { status: 'received', updatedAt: new Date() } });
      return tx.invoiceItem.delete({ where: { id } });
    }, actorId);
  }
}

// ─── Helpers ──────────────────────────────────────────────

function generateInvoiceNumber(): string {
  const year = new Date().getFullYear();
  return `INV-${year}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

/** Singleton instance */
export const invoices = new InvoiceRepository();
export default invoices;
