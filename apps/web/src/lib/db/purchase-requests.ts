import {lockFinancialWriter} from './financial-lock-order'
/**
 * PurchaseRequestRepository — CRUD + grouping + email + status machine
 *
 * Mirrors BOMRepository / CounterpartyRepository: singleton, manual UUID, manual updatedAt.
 * PurchaseRequest is supplier-scoped (one request per supplier per grouping action).
 * PurchaseRequestItem is a child with onDelete: Cascade.
 *
 * Email "sending" in dev is LOG-BASED: send()/resend() write a row to EmailLog
 * (direction='outbound', linked to project + supplier) and flip status to 'sent'.
 * Real SMTP via the Python worker (PROC-14) is deferred — see M005-CONTEXT.
 */

import { prisma } from './prisma';
import type {
  PurchaseRequest,
  PurchaseRequestItem,
  BOMItem,
  Counterparty,
  Project,
  Prisma,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { purchaseAccess,missingPurchase } from '@/lib/auth/purchase-access';
import type { SessionUser } from '@/lib/auth/session';
import { NotFoundError, ValidationError, ConflictError } from './errors';
import { reserveLine,releaseRequestReservations } from './warehouse-reservations';

export type PurchaseRequestStatus =
  | 'draft'
  | 'sent'
  | 'responded'
  | 'partial'
  | 'closed'
  | 'cancelled';

/** Valid status transitions (PROC-17). `sent` re-allows `sent` for resend. */
const VALID_TRANSITIONS: Record<PurchaseRequestStatus, PurchaseRequestStatus[]> = {
  draft: ['sent', 'cancelled'],
  sent: ['responded', 'partial', 'closed', 'cancelled', 'sent'],
  responded: ['partial', 'closed', 'cancelled'],
  partial: ['closed', 'cancelled'],
  closed: [],
  cancelled: [],
};

const COMPANY_EMAIL = process.env.COMPANY_EMAIL ?? 'zakupki@company.local';

export type PurchaseRequestItemCreateInput = {
  bomItemId: string;
  quantity: number;
  warehouseReservation?: {warehouseItemId:string;quantity:number};
  price?: number;
  available?: boolean;
  availableQty?: number;
  deliveryDays?: number;
  notes?: string;
};

export type PurchaseRequestCreateInput = {
  projectId: string;
  supplierId: string;
  number?: string;
  emailTo?: string;
  emailSubject?: string;
  emailBody?: string;
  notes?: string;
  items?: PurchaseRequestItemCreateInput[];
};

export type PurchaseRequestUpdateInput = Omit<
  Prisma.PurchaseRequestUncheckedUpdateInput,
  'updatedAt' | 'status' | 'sentAt' | 'responseAt'
> & {
  updatedAt?: never;
};

/** Result of grouping a locked BOM's items by supplier. */
export type SupplierGroup = {
  supplierId: string;
  supplier: Counterparty;
  items: BOMItem[];
};

/** PurchaseRequest with optional relations included (findById/findMany include paths). */
export type PurchaseRequestWithRelations = PurchaseRequest & {
  Counterparty?: Counterparty | null;
  Project?: Project | null;
  PurchaseRequestItem?: (PurchaseRequestItem & { BOMItem?: BOMItem })[];
};

// Validate the relation inside the write transaction, including requests
// without stock reservations. Foreign and absent BOM lines look identical.
async function assertPurchaseBomItems(tx: Prisma.TransactionClient, projectId: string, items: PurchaseRequestItemCreateInput[]) {
  if (!Array.isArray(items) || items.some(item => !item || typeof item.bomItemId !== 'string' || !item.bomItemId || typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0)) {
    throw new ValidationError('Некорректная позиция закупки.');
  }
  const ids = [...new Set(items.map(item => item.bomItemId))];
  if (!ids.length) return;
  const found = await tx.bOMItem.findMany({
    where: { id: { in: ids }, BOM: { projectId, Project: { deletedAt: null } } },
    select: { id: true },
  });
  if (found.length !== ids.length) throw new NotFoundError('Позиция спецификации этого проекта не найдена.');
}

function purchaseLineData(item: PurchaseRequestItemCreateInput) {
  return { bomItemId:item.bomItemId, quantity:item.quantity, price:item.price,
    available:item.available, availableQty:item.availableQty, deliveryDays:item.deliveryDays, notes:item.notes };
}

export class PurchaseRequestRepository {
  // ─── CRUD ───────────────────────────────────────────────

  /**
   * Create a PurchaseRequest with auto-generated number, status='draft', updatedAt.
   * Optionally nests PurchaseRequestItems.
   */
  async create(
    data: PurchaseRequestCreateInput
  ): Promise<PurchaseRequest & { PurchaseRequestItem?: PurchaseRequestItem[] }> {
    const { items, ...requestData } = data;
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
      await assertPurchaseBomItems(tx, data.projectId, items ?? []);
      const lines=(items??[]).map(item=>({item:{...purchaseLineData(item),id:randomUUID()},warehouseReservation:item.warehouseReservation}));
      const created=await tx.purchaseRequest.create({data:{...requestData,id:randomUUID(),number:requestData.number??generateRequestNumber(),status:'draft',updatedAt:new Date(),PurchaseRequestItem:{create:lines.map(({item})=>item)}},include:{PurchaseRequestItem:true}});
      for(const {item,warehouseReservation:r} of lines.sort((a,b)=>(a.warehouseReservation?.warehouseItemId??'').localeCompare(b.warehouseReservation?.warehouseItemId??''))){
        if(r)await reserveLine(tx,item,created.projectId,r.warehouseItemId,r.quantity);
      }
      return created;
    },{isolationLevel:'ReadCommitted'});
  }

  async findById(
    id: string,
    include = false,
    projectScope?: Prisma.ProjectWhereInput
  ): Promise<PurchaseRequestWithRelations | null> {
    return prisma.purchaseRequest.findFirst({
      where: { id,...(projectScope?{Project:projectScope}:{}) },
      include: include
        ? {
            PurchaseRequestItem: { include: { BOMItem: true } },
            Counterparty: true,
            Project: true,
          }
        : undefined,
    });
  }

  async findMany(filters: {
    projectId?: string;
    supplierId?: string;
    status?: PurchaseRequestStatus | string;
    managerId?: string;
  } = {}): Promise<PurchaseRequestWithRelations[]> {
    // Явная аннотация типа нужна, чтобы разорвать рекурсивный вывод типов
    // (query-extension $extends → TS2321 excessive stack depth).
    const args: Prisma.PurchaseRequestFindManyArgs = {
      where: {
        projectId: filters.projectId,
        supplierId: filters.supplierId,
        status: filters.status,
        Project: {deletedAt:null,...(filters.managerId?{managerId:filters.managerId}:{})},
      },
      orderBy: { createdAt: 'desc' },
      include: { Counterparty: true, Project: true },
    };
    return prisma.purchaseRequest.findMany(args) as Promise<PurchaseRequestWithRelations[]>;
  }

  async update(id: string, data: PurchaseRequestUpdateInput): Promise<PurchaseRequest> {
    return prisma.purchaseRequest.update({
      where: { id },
      data: { ...data, updatedAt: new Date() },
    });
  }

  async delete(id: string): Promise<PurchaseRequest> {
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
      await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${id} FOR UPDATE`;
      const items=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "PurchaseRequestItem" WHERE "requestId"=${id} ORDER BY id FOR UPDATE`;
      await releaseRequestReservations(tx,items.map(i=>i.id));
      return tx.purchaseRequest.delete({where:{id}});
    });
  }

  // ─── Grouping (PROC-07, PROC-11) ───────────────────────

  /**
   * Group a BOM's items by supplierId. Requires the BOM to be locked.
   * Items without an assigned supplier are skipped (returned separately by the caller if desired).
   */
  async groupBOMBySupplier(bomId: string,projectScope?:Prisma.ProjectWhereInput): Promise<SupplierGroup[]> {
    const bom = await prisma.bOM.findFirst({
      where: { id: bomId,...(projectScope?{Project:projectScope}:{}) },
      include: { BOMItem: true, Project: true },
    });
    if (!bom) {
      if(projectScope)throw missingPurchase();
      throw new NotFoundError('BOM not found');
    }
    if (bom.status !== 'locked') {
      throw new ValidationError(
        `BOM must be locked before creating purchase requests (current status: ${bom.status})`
      );
    }

    const bySupplier = new Map<string, BOMItem[]>();
    for (const item of bom.BOMItem) {
      if (!item.supplierId) continue;
      const list = bySupplier.get(item.supplierId);
      if (list) list.push(item);
      else bySupplier.set(item.supplierId, [item]);
    }

    const groups: SupplierGroup[] = [];
    for (const [supplierId, items] of bySupplier) {
      const supplier = await prisma.counterparty.findUnique({
        where: { id: supplierId },
      });
      if (!supplier) continue;
      groups.push({ supplierId, supplier, items });
    }
    return groups;
  }

  // ─── Email (PROC-12, PROC-13, PROC-15, PROC-16) ────────

  /**
   * Build the request email subject + body and persist them onto the request.
   * Idempotent — regenerates from current supplier/items/project each call.
   */
  private async lockedMailRequest(tx:Prisma.TransactionClient,requestId:string,actor:SessionUser,nowait=false){
    if(nowait){
      // A concurrent mail action is rejected, not queued into a second send.
      const rows=await tx.$queryRaw<{locked:boolean}[]>`SELECT pg_try_advisory_xact_lock(hashtextextended(${'purchase-mail:' + requestId},0)) AS locked`;
      if(!rows[0].locked)throw new ConflictError('Отправка уже выполняется.');
    }
    await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${requestId} FOR UPDATE`;
    const request=await tx.purchaseRequest.findUnique({where:{id:requestId},include:{Counterparty:true,Project:true,PurchaseRequestItem:{include:{BOMItem:true}}}});
    if(!request)throw missingPurchase();
    await purchaseAccess(requestId,'request',true,actor,tx);
    return request;
  }

  async generateEmailContent(requestId:string,actor:SessionUser){
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const request=await this.lockedMailRequest(tx,requestId,actor);
      if(!request.Counterparty)throw new ValidationError('Request has no supplier');
      const {subject,body}=buildEmailContent(request.Counterparty,request.PurchaseRequestItem.map(i=>i.BOMItem),request.Project?.name??request.projectId);
      const updated=await tx.purchaseRequest.update({where:{id:requestId},data:{emailTo:request.Counterparty.email??null,emailSubject:subject,emailBody:body,updatedAt:new Date()}});
      return {subject,body,emailTo:updated.emailTo};
    },{isolationLevel:'ReadCommitted'});
  }

  private async mail(requestId:string,actor:SessionUser,resend:boolean):Promise<{request:PurchaseRequest;emailLog:EmailLogRow}>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const request=await this.lockedMailRequest(tx,requestId,actor,true);
      if(resend?!['sent','responded','partial'].includes(request.status):request.status!=='draft')throw new ConflictError('Отправка недоступна в текущем статусе: '+request.status);
      if(!request.Counterparty?.email)throw new ValidationError('Supplier has no email address');
      const generated=!request.emailSubject||!request.emailBody;
      const content=generated?buildEmailContent(request.Counterparty,request.PurchaseRequestItem.map(i=>i.BOMItem),request.Project?.name??request.projectId):{subject:request.emailSubject!,body:request.emailBody!};
      const to=(generated?request.Counterparty.email:request.emailTo??request.Counterparty.email);
      const now=new Date();
      const emailLog=await tx.emailLog.create({data:{id:randomUUID(),purchaseRequestId:requestId,projectId:request.projectId,supplierId:request.supplierId,direction:'outbound',subject:content.subject,body:content.body,from:COMPANY_EMAIL,to,sentAt:now}});
      const updated=await tx.purchaseRequest.update({where:{id:requestId},data:{emailSubject:content.subject,emailBody:content.body,emailTo:to,status:'sent',sentAt:now,updatedAt:now}});
      return {request:updated,emailLog};
    },{isolationLevel:'ReadCommitted'});
  }
  async send(requestId:string,actor:SessionUser){return this.mail(requestId,actor,false)}
  async resend(requestId:string,actor:SessionUser){return this.mail(requestId,actor,true)}

  // ─── Status machine (PROC-17) ──────────────────────────

  async transitionStatus(
    requestId: string,
    newStatus: PurchaseRequestStatus,
    extra: Partial<Pick<PurchaseRequest, 'sentAt' | 'responseAt'>> = {}
  ): Promise<PurchaseRequest> {
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
    await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${requestId} FOR UPDATE`;
    const request = await tx.purchaseRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundError('PurchaseRequest not found');
    if(request.status==='cancelled' && newStatus==='cancelled') return request;
    const allowed = VALID_TRANSITIONS[request.status as PurchaseRequestStatus];
    if (!allowed || !allowed.includes(newStatus)) {
      throw new ValidationError(
        `Invalid status transition: ${request.status} → ${newStatus}`
      );
    }
    if(newStatus==='cancelled'){
      const items=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "PurchaseRequestItem" WHERE "requestId"=${requestId} ORDER BY id FOR UPDATE`;
      await releaseRequestReservations(tx,items.map(i=>i.id));
    }
    return tx.purchaseRequest.update({where:{id:requestId},data:{status:newStatus,updatedAt:new Date(),...(newStatus==='responded'&&!request.responseAt?{responseAt:new Date()}:{}),...extra}});
    });
  }

  // ─── Items ─────────────────────────────────────────────

  async addItem(
    requestId: string,
    item: PurchaseRequestItemCreateInput
  ): Promise<PurchaseRequestItem> {
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
      await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${requestId} FOR UPDATE`;
      const request=await tx.purchaseRequest.findUnique({where:{id:requestId},select:{projectId:true}});
      if(!request)throw new NotFoundError('Закупка не найдена.');
      await assertPurchaseBomItems(tx,request.projectId,[item]);
      return tx.purchaseRequestItem.create({data:{...purchaseLineData(item),id:randomUUID(),requestId}});
    });
  }

  async findItems(requestId: string,projectScope?:Prisma.ProjectWhereInput): Promise<PurchaseRequestItem[]> {
    return prisma.purchaseRequestItem.findMany({
      where: { requestId,...(projectScope?{PurchaseRequest:{Project:projectScope}}:{}) },
      include: { BOMItem: true },
      orderBy: { BOMItem: { rowNumber: 'asc' } },
    });
  }

  async removeItem(itemId: string): Promise<PurchaseRequestItem> {
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
      await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${itemId} FOR UPDATE`;
      await releaseRequestReservations(tx,[itemId]);
      return tx.purchaseRequestItem.delete({where:{id:itemId}});
    });
  }
}

// ─── Helpers ──────────────────────────────────────────────

function generateRequestNumber(): string {
  const year = new Date().getFullYear();
  return `PR-${year}-${randomUUID().slice(0, 8).toUpperCase()}`;
}

function buildEmailContent(
  supplier: Counterparty,
  items: BOMItem[],
  projectName: string
): { subject: string; body: string } {
  const subject = `Запрос коммерческого предложения по проекту «${projectName}»`;
  const itemLines = items
    .map((it, i) => {
      const article = it.article ? ` (арт. ${it.article})` : '';
      return `${i + 1}. ${it.name}${article} — ${it.quantity} ${it.unit}`;
    })
    .join('\n');
  const body = [
    `Добрый день, ${supplier.name}!`,
    '',
    `Прошу выставить счёт на следующие позиции по проекту «${projectName}»:`,
    '',
    itemLines,
    '',
    'С уважением,',
    'Команда закупок',
  ].join('\n');
  return { subject, body };
}

// Avoid importing the full EmailLog type just for a return annotation alias.
type EmailLogRow = {
  id: string;
  projectId: string | null;
  supplierId: string | null;
  direction: string;
  subject: string;
  body: string;
  from: string;
  to: string;
  sentAt: Date;
};



/** Singleton instance */
export const purchaseRequests = new PurchaseRequestRepository();
export default purchaseRequests;
