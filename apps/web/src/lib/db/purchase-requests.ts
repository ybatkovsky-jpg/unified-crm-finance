import {lockFinancialWriter} from './financial-lock-order'
import { exactJson } from '@/lib/api/exact-json'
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
import { createHash, randomUUID } from 'node:crypto';
import { purchaseAccess,missingPurchase } from '@/lib/auth/purchase-access';
import type { SessionUser } from '@/lib/auth/session';
import { NotFoundError, ValidationError, ConflictError, GoneError } from './errors';
import { reserveLine,releaseRequestReservations } from './warehouse-reservations';
import { assertPurchaseDemandAvailable, getPurchaseDemandSnapshot, lockProjectBomForUpdate } from './purchase-demand';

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

const PURCHASE_REQUEST_CREATE_OPERATION = 'purchase-request:create';
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

/** Stable representation of everything that changes the created request/side effects. */
function purchaseRequestCreateHash(data: PurchaseRequestCreateInput): string {
  const items = [...(data.items ?? [])].map(item => ({
    bomItemId: item.bomItemId,
    quantity: item.quantity,
    price: item.price ?? 0,
    available: item.available ?? false,
    availableQty: item.availableQty ?? 0,
    deliveryDays: item.deliveryDays ?? 0,
    notes: item.notes ?? null,
    warehouseReservation: item.warehouseReservation
      ? { warehouseItemId: item.warehouseReservation.warehouseItemId, quantity: item.warehouseReservation.quantity }
      : null,
  })).sort((a, b) => a.bomItemId.localeCompare(b.bomItemId));
  return createHash('sha256').update(JSON.stringify({
    projectId: data.projectId,
    supplierId: data.supplierId,
    number: data.number ?? null,
    emailTo: data.emailTo ?? null,
    emailSubject: data.emailSubject ?? null,
    emailBody: data.emailBody ?? null,
    notes: data.notes ?? null,
    items,
  })).digest('hex');
}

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
  const invalidPrice = (price: unknown) => price !== undefined && (typeof price !== 'number' || !Number.isFinite(price) || price < 0 || price > 9_999_999_999_999.99);
  if (!Array.isArray(items) || items.some(item => !item || typeof item.bomItemId !== 'string' || !item.bomItemId || typeof item.quantity !== 'number' || !Number.isFinite(item.quantity) || item.quantity <= 0 || invalidPrice(item.price))) {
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
   * Server-side idempotency is keyed by the authenticated actor and operation.
   * Replay is checked before demand validation; a deleted target produces 410.
   */
  async create(
    data: PurchaseRequestCreateInput,
    actor: SessionUser,
    idempotencyKey: string,
  ): Promise<PurchaseRequest & { PurchaseRequestItem?: PurchaseRequestItem[] }> {
    if (typeof idempotencyKey !== 'string' || !IDEMPOTENCY_KEY_RE.test(idempotencyKey)) {
      throw new ValidationError('Некорректный ключ идемпотентности.');
    }
    const { items, ...requestData } = data;
    const operation = PURCHASE_REQUEST_CREATE_OPERATION;
    const requestHash = purchaseRequestCreateHash(data);
    const replayResult = async (db: Prisma.TransactionClient) => {
      const existing = await db.purchaseRequestIdempotency.findUnique({
        where: { actorId_operation_idempotencyKey: { actorId: actor.id, operation, idempotencyKey } },
      });
      if (!existing) return null;
      if (existing.requestHash !== requestHash || existing.projectId !== data.projectId) {
        throw new ConflictError('Ключ идемпотентности уже использован с другим составом запроса.');
      }
      if (existing.requestId) {
        const live = await db.purchaseRequest.findUnique({ where: { id: existing.requestId }, select: { id: true, projectId: true } });
        if (live && live.projectId === existing.projectId) {
          return existing.resultSnapshot as unknown as PurchaseRequest & { PurchaseRequestItem?: PurchaseRequestItem[] };
        }
      }
      throw new GoneError('Запрос с этим ключом уже выполнен, но исходная закупочная заявка удалена.');
    };
    let transactionResult: PurchaseRequest & { PurchaseRequestItem?: PurchaseRequestItem[] };
    try {
      transactionResult = await prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
      const earlyReplay = await replayResult(tx);
      if (earlyReplay) return earlyReplay;
      const bom = await lockProjectBomForUpdate(tx, data.projectId);
      // The first lookup happened before waiting for the BOM lock. Re-read after
      // the wait so a concurrent same-key request is returned as a replay.
      const afterLockReplay = await replayResult(tx);
      if (afterLockReplay) return afterLockReplay;
      if (items?.length) {
        if (!bom) throw new NotFoundError('Позиция спецификации этого проекта не найдена.');
        await assertPurchaseBomItems(tx, data.projectId, items);
        await assertPurchaseDemandAvailable(tx, data.projectId, items.map(item => ({ bomItemId: item.bomItemId, quantity: item.quantity })));
      }
      const lines=(items??[]).map(item=>({item:{...purchaseLineData(item),id:randomUUID()},warehouseReservation:item.warehouseReservation}));
      const created=await tx.purchaseRequest.create({data:{...requestData,id:randomUUID(),number:requestData.number??generateRequestNumber(),status:'draft',updatedAt:new Date(),PurchaseRequestItem:{create:lines.map(({item})=>item)}},include:{PurchaseRequestItem:true}});
      for(const {item,warehouseReservation:r} of lines.sort((a,b)=>(a.warehouseReservation?.warehouseItemId??'').localeCompare(b.warehouseReservation?.warehouseItemId??''))){
        if(r)await reserveLine(tx,item,created.projectId,r.warehouseItemId,r.quantity);
      }
      const snapshot = exactJson(created) as Prisma.InputJsonValue;
      await tx.purchaseRequestIdempotency.create({data:{
        id:randomUUID(), actorId:actor.id, operation, idempotencyKey, requestHash,
        projectId:data.projectId, requestId:created.id, resultSnapshot:snapshot,
      }});
      return created;
      },{isolationLevel:'ReadCommitted'});
    } catch (error) {
      // Same-key concurrent tx can lose the unique race only when there was no
      // BOM row to serialize on (e.g. an empty request). Replay the winner.
      if ((error as { code?: string }).code === 'P2002') {
        const replay = await replayResult(prisma as unknown as Prisma.TransactionClient);
        if (replay) return replay;
      }
      throw error;
    }
    return transactionResult;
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
      const ref=await tx.purchaseRequest.findUnique({where:{id},select:{projectId:true}});
      if(!ref)throw new NotFoundError('PurchaseRequest not found');
      await lockProjectBomForUpdate(tx,ref.projectId);
      await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${id} FOR UPDATE`;
      const items=await tx.$queryRaw<{id:string}[]>`SELECT id FROM "PurchaseRequestItem" WHERE "requestId"=${id} ORDER BY id FOR UPDATE`;
      const received=await tx.purchaseRequestItem.count({where:{requestId:id,itemStatus:'received'}});
      if(received>0)throw new ConflictError('Нельзя удалить закупочную заявку с полученными позициями.');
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

  /**
   * PR-FIX-11 read-only detector: report per-BOMItem demand, allocated and
   * remaining quantities including historical over-allocation. Never mutates
   * or auto-cancels duplicate requests.
   */
  async getDemandByBom(bomId: string, projectScope?: Prisma.ProjectWhereInput) {
    const bom = await prisma.bOM.findFirst({
      where: { id: bomId, ...(projectScope ? { Project: projectScope } : {}) },
      select: { id: true, projectId: true, status: true },
    });
    if (!bom) {
      if (projectScope) throw missingPurchase();
      throw new NotFoundError('BOM not found');
    }
    const snapshot = await getPurchaseDemandSnapshot(prisma as unknown as Prisma.TransactionClient, bom.projectId);
    if (!snapshot) throw new NotFoundError('BOM not found');
    return {
      bomId: bom.id,
      projectId: bom.projectId,
      bomStatus: bom.status,
      overAllocated: snapshot.items.some(item => item.remaining < -1e-6),
      items: snapshot.items,
    };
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
    extra: Partial<Pick<PurchaseRequest, 'sentAt' | 'responseAt'>> = {},
    options: { actorId?: string; reason?: string } = {},
  ): Promise<PurchaseRequest> {
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
    const ref=await tx.purchaseRequest.findUnique({where:{id:requestId},select:{projectId:true}});
    if(!ref)throw new NotFoundError('PurchaseRequest not found');
    await lockProjectBomForUpdate(tx,ref.projectId);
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
    if(newStatus==='cancelled'||newStatus==='closed'){
      const items=await tx.$queryRaw<{id:string; itemStatus:string; quantity:number; name:string}[]>`
        SELECT p.id, p."itemStatus", p.quantity, b.name
        FROM "PurchaseRequestItem" p JOIN "BOMItem" b ON b.id=p."bomItemId"
        WHERE p."requestId"=${requestId} ORDER BY p.id FOR UPDATE OF p
      `;
      if(options.reason!==undefined&&(typeof options.reason!=='string'||options.reason.length>2000))throw new ValidationError('Некорректная причина закрытия закупки.');
      if(newStatus==='closed'){
        const unreceived=items.filter(i=>i.itemStatus!=='received');
        const reason=(options.reason??'').trim();
        if(unreceived.length&&!reason)throw new ValidationError('Для закрытия неполной закупки укажите причину.');
        if(unreceived.length){
          await tx.auditLog.create({data:{id:randomUUID(),userId:options.actorId??null,entityType:'purchase_request',entityId:requestId,action:'partial_close',
            changes:{from:request.status,to:'closed'},metadata:{reason,unreceived:unreceived.map(i=>({id:i.id,name:i.name,quantity:i.quantity,itemStatus:i.itemStatus}))}}});
        }
      }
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
      const ref=await tx.purchaseRequest.findUnique({where:{id:requestId},select:{projectId:true}});
      if(!ref)throw new NotFoundError('Закупка не найдена.');
      await lockProjectBomForUpdate(tx,ref.projectId);
      await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${requestId} FOR UPDATE`;
      const request=await tx.purchaseRequest.findUnique({where:{id:requestId},select:{projectId:true,status:true}});
      if(!request)throw new NotFoundError('Закупка не найдена.');
      if(request.status!=='draft')throw new ConflictError('Изменять состав закупочной заявки можно только в черновике.');
      await assertPurchaseBomItems(tx,request.projectId,[item]);
      if(await tx.purchaseRequestItem.findFirst({where:{requestId,bomItemId:item.bomItemId},select:{id:true}}))throw new ConflictError('Позиция уже присутствует в закупочной заявке.');
      await assertPurchaseDemandAvailable(tx,request.projectId,[{bomItemId:item.bomItemId,quantity:item.quantity}]);
      return tx.purchaseRequestItem.create({data:{...purchaseLineData(item),id:randomUUID(),requestId}});
    });
  }

  /** POLICY-06: quantity may change only in a draft, and only within the remaining demand. */
  async updateItemQuantity(itemId: string, quantity: number): Promise<PurchaseRequestItem & { BOMItem?: BOMItem | null }> {
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) {
      throw new ValidationError('Некорректное количество позиции закупки.');
    }
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
      const ref=await tx.purchaseRequestItem.findUnique({where:{id:itemId},select:{requestId:true,PurchaseRequest:{select:{projectId:true}}}});
      if(!ref)throw new NotFoundError('Позиция закупки не найдена.');
      await lockProjectBomForUpdate(tx,ref.PurchaseRequest.projectId);
      await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${ref.requestId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${itemId} FOR UPDATE`;
      const current=await tx.purchaseRequestItem.findUnique({where:{id:itemId},include:{PurchaseRequest:{select:{status:true,projectId:true}}}});
      if(!current)throw new NotFoundError('Позиция закупки не найдена.');
      if(current.PurchaseRequest.status!=='draft')throw new ConflictError('Изменять количество можно только в черновике закупочной заявки.');
      if(current.itemStatus!=='ordered')throw new ConflictError('Полученную позицию нельзя изменять или удалять.');
      await assertPurchaseDemandAvailable(tx,current.PurchaseRequest.projectId,[{bomItemId:current.bomItemId,quantity}],{excludeItemId:itemId,allowNotAbovePrevious:current.quantity});
      return tx.purchaseRequestItem.update({where:{id:itemId},data:{quantity},include:{BOMItem:true}});
    },{isolationLevel:'ReadCommitted'});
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
      const ref=await tx.purchaseRequestItem.findUnique({where:{id:itemId},select:{requestId:true,PurchaseRequest:{select:{projectId:true}}}});
      if(!ref)throw new NotFoundError('Позиция закупки не найдена.');
      await lockProjectBomForUpdate(tx,ref.PurchaseRequest.projectId);
      await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${ref.requestId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE id=${itemId} FOR UPDATE`;
      const current=await tx.purchaseRequestItem.findUnique({where:{id:itemId},select:{itemStatus:true,PurchaseRequest:{select:{status:true}}}});
      if(!current)throw new NotFoundError('Позиция закупки не найдена.');
      if(current.itemStatus==='received')throw new ConflictError('Нельзя удалить полученную позицию закупки.');
      if(current.PurchaseRequest.status!=='draft')throw new ConflictError('Изменять состав закупочной заявки можно только в черновике.');
      await releaseRequestReservations(tx,[itemId]);
      return tx.purchaseRequestItem.delete({where:{id:itemId}});
    },{isolationLevel:'ReadCommitted'});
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
