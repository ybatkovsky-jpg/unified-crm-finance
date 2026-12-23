/**
 * DeliveryRepository — deliveries + status machine + auto warehouse update (S07)
 *
 * Mirrors the procurement repository pattern; reuses shared lib/db/errors.ts.
 *
 * Status machine: pending → shipped → in_transit → delivered (+ cancelled from
 * any pre-delivered state).
 *
 * On transition to `delivered`, deliver() sets actualDate and, for each invoice
 * item linked to a BOMItem, find-or-creates a WarehouseItem (match by article,
 * then name) and applies an `in` transaction — closing the procurement loop into
 * the warehouse (S06 integration). A delivered guard prevents double-processing.
 */

import { prisma } from './prisma';
import type { Delivery, Counterparty, Project, Invoice, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type {SessionUser} from '@/lib/auth/session';
import {lockLogisticsProject,logisticsProjectScope,missingLogistics,type LogisticsMode} from './logistics-access';
import {lockFinancialWriter} from './financial-lock-order';
import {lockOpenOrder} from './project-open';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { warehouse } from './warehouse';
import { lockProjectBomForUpdate } from './purchase-demand';
import { toKopecks } from '@/lib/finance/money';
import { postSingleAllocationOperationalCost } from './finance-cost';

export { NotFoundError, ValidationError } from './errors';

export type DeliveryStatus = 'pending' | 'shipped' | 'in_transit' | 'delivered' | 'cancelled';

const VALID_TRANSITIONS: Record<DeliveryStatus, DeliveryStatus[]> = {
  pending: ['shipped', 'in_transit', 'delivered', 'cancelled'],
  shipped: ['in_transit', 'delivered', 'cancelled'],
  in_transit: ['delivered', 'cancelled'],
  delivered: [],
  cancelled: [],
};

export type DeliveryCreateInput = {
  projectId: string;
  supplierId: string;
  invoiceId?: string;
  deliveryType?: string;
  trackingNumber?: string;
  carrier?: string;
  fromLocation?: string;
  toLocation?: string;
  cost?: number;
  costAllocationId?: string;
  estimatedDate?: Date;
  notes?: string;
};

export type DeliveryUpdateInput = {
  deliveryType?: string | null;
  trackingNumber?: string | null;
  carrier?: string | null;
  fromLocation?: string | null;
  toLocation?: string | null;
  cost?: number | null;
  costAllocationId?: string | null;
  estimatedDate?: Date | null;
  notes?: string | null;
};

export type DeliveryWithRelations = Delivery & {
  Counterparty?: Counterparty | null;
  Project?: Project | null;
  Invoice?: Invoice | null;
};

export class DeliveryRepository {
  async create(data: DeliveryCreateInput,actor?:SessionUser): Promise<Delivery> {
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await lockFinancialWriter(tx);
      if(actor)await lockLogisticsProject(tx,data.projectId,actor,'create');
      await lockOpenOrder(tx,data.projectId);
      if(data.costAllocationId&&!await tx.acceptanceAllocation.findFirst({where:{id:data.costAllocationId,acceptanceAct:{projectId:data.projectId}},select:{id:true}}))throw new ValidationError('Распределение затрат не принадлежит проекту.')
      return tx.delivery.create({
      data: {
        id: randomUUID(),
        projectId: data.projectId,
        supplierId: data.supplierId,
        invoiceId: data.invoiceId,
        status: 'pending',
        deliveryType: data.deliveryType,
        trackingNumber: data.trackingNumber,
        carrier: data.carrier,
        fromLocation: data.fromLocation,
        toLocation: data.toLocation,
        cost: data.cost ?? null,
        costAllocationId: data.costAllocationId ?? null,
        estimatedDate: data.estimatedDate,
        notes: data.notes,
        updatedAt: new Date(),
      },
    });
    });
  }

  async findById(id: string,actor?:SessionUser,mode:LogisticsMode='read'): Promise<DeliveryWithRelations | null> {
    return prisma.delivery.findFirst({
      where: { id,...(actor?{Project:logisticsProjectScope(actor,mode)}:{}) },
      include: { Counterparty: true, Project: true, Invoice: true },
    });
  }

  async findMany(filters: { projectId?: string; supplierId?: string; status?: DeliveryStatus | string; managerId?:string } = {}): Promise<DeliveryWithRelations[]> {
    // Явная аннотация типа нужна, чтобы разорвать рекурсивный вывод типов
    // (query-extension $extends → TS2321 excessive stack depth).
    const args: Prisma.DeliveryFindManyArgs = {
      where: { projectId: filters.projectId, supplierId: filters.supplierId, status: filters.status, Project:{deletedAt:null,...(filters.managerId?{managerId:filters.managerId}:{})} },
      orderBy: { createdAt: 'desc' },
      include: { Counterparty: true, Project: true, Invoice: true },
    };
    return prisma.delivery.findMany(args) as Promise<DeliveryWithRelations[]>;
  }

  async update(id: string, data: DeliveryUpdateInput,actor:SessionUser): Promise<Delivery> {
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`;
    await tx.$queryRaw`SELECT id FROM "Delivery" WHERE id=${id} FOR UPDATE`;
    let current=await tx.delivery.findFirst({where:{id,Project:logisticsProjectScope(actor,'metadata')}});
    if(!current)throw missingLogistics();
    await lockLogisticsProject(tx,current.projectId,actor,'metadata');
    // Re-read under the project lock so a concurrent completion cannot leave us with stale status/cost.
    current=await tx.delivery.findUniqueOrThrow({where:{id}});
    if(data.costAllocationId&&!await tx.acceptanceAllocation.findFirst({where:{id:data.costAllocationId,acceptanceAct:{projectId:current.projectId}},select:{id:true}}))throw new ValidationError('Распределение затрат не принадлежит проекту.')
    if(current.status==='delivered'){
      if(data.cost!==undefined&&(data.cost??null)!==(current.cost==null?null:Number(current.cost)))throw new ConflictError('Стоимость завершённой доставки уже проведена; требуется корректирующая операция.')
      if(data.costAllocationId!==undefined&&(data.costAllocationId??null)!==current.costAllocationId)throw new ConflictError('Распределение затрат завершённой доставки нельзя менять без корректирующей операции.')
    }
    return tx.delivery.update({
      where: { id },
      data: { ...data, updatedAt: new Date() },
    });
    });
  }

  /**
   * Transition status. Transitioning to `delivered` triggers the auto warehouse
   * update (deliver()). Validates the status machine.
   */
  async transitionStatus(id:string,newStatus:DeliveryStatus,actor:SessionUser):Promise<Delivery>{
    if(!VALID_STATUSES.includes(newStatus))throw new ValidationError('Invalid status: '+newStatus);
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)`;
      if(newStatus==='delivered')await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,401)`;
      if(newStatus==='delivered'){
        // Canonical order: financial-period advisory -> receipt advisory -> BOM ->
        // Delivery/Project -> Invoice -> PurchaseRequest -> items -> stock.
        // Locking BOM only after Project/Invoice would create a lock-order cycle.
        const preliminary=await tx.delivery.findFirst({where:{id,Project:logisticsProjectScope(actor,'delivery-status')},select:{projectId:true}});
        if(!preliminary)throw missingLogistics();
        await lockProjectBomForUpdate(tx,preliminary.projectId);
      }
      await tx.$queryRaw`SELECT id FROM "Delivery" WHERE id=${id} FOR UPDATE`;
      const current=await tx.delivery.findFirst({where:{id,Project:logisticsProjectScope(actor,'delivery-status')}});
      if(!current)throw missingLogistics();
      await lockLogisticsProject(tx,current.projectId,actor,'delivery-status');
      if(!VALID_TRANSITIONS[current.status as DeliveryStatus]?.includes(newStatus))throw new ConflictError('Invalid status transition: '+current.status+' → '+newStatus);
      const now=new Date();
      const updated=await tx.delivery.update({where:{id},data:{status:newStatus,updatedAt:now,...(newStatus==='delivered'?{actualDate:now}:{})}});
      if(newStatus==='delivered'&&current.invoiceId)await this.updateWarehouseFromInvoice(tx,current,now);
      if(newStatus==='delivered'&&current.cost!==null){
        let amountKopecks:bigint;
        try{amountKopecks=toKopecks(current.cost)}catch{throw new ValidationError('Некорректная стоимость доставки для финансового учёта.')}
        if(amountKopecks>0n){
          const posted=await postSingleAllocationOperationalCost(tx,{
            projectId:current.projectId,actorId:actor.id,costClass:'DELIVERY',sourceType:'DELIVERY_PERFORMED',
            sourceId:current.id,sourceRevision:1,amountKopecks,occurredAt:now,allocationId:current.costAllocationId,
          })
          if(!posted.posted)throw new ConflictError('Стоимость доставки не отнесена к распределению: укажите распределение затрат в доставке до завершения.')
        }
      }
      return updated;
    },{isolationLevel:'ReadCommitted'});
  }

  private async updateWarehouseFromInvoice(tx:Prisma.TransactionClient,delivery:Delivery,now:Date):Promise<void> {
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id=${delivery.invoiceId!} FOR UPDATE`;
    const invoice = await tx.invoice.findUnique({
      where: { id: delivery.invoiceId! },
      include: { InvoiceItem: { include: { BOMItem: {include:{BOM:{select:{projectId:true}}}} } } },
    });
    if (!invoice) throw new NotFoundError('Invoice not found');
    if(invoice.projectId!==delivery.projectId||invoice.supplierId!==delivery.supplierId)throw new ConflictError('Счёт не соответствует доставке.');

    // A linked request has one authoritative full receipt via its invoice.
    // Partial/many-to-one mapping requires an explicit allocation model.
    let purchaseLines: {id:string;bomItemId:string;quantity:number;itemStatus:string}[]=[];
    if(invoice.purchaseRequestId){
      await tx.$queryRaw`SELECT id FROM "PurchaseRequest" WHERE id=${invoice.purchaseRequestId} FOR UPDATE`;
      await tx.$queryRaw`SELECT id FROM "PurchaseRequestItem" WHERE "requestId"=${invoice.purchaseRequestId} ORDER BY id FOR UPDATE`;
      const request=await tx.purchaseRequest.findUnique({where:{id:invoice.purchaseRequestId},include:{PurchaseRequestItem:true}});
      if(!request||request.projectId!==delivery.projectId||request.supplierId!==delivery.supplierId)throw new ConflictError('Счёт не соответствует заявке.');
      if(!['sent','responded','partial'].includes(request.status))throw new ConflictError('Заявка не готова к приёмке.');
      if(invoice.status!=='approved')throw new ConflictError('Сначала одобрите связанный счёт.');
      purchaseLines=request.PurchaseRequestItem;
      const unique=new Set(purchaseLines.map(line=>line.bomItemId));
      if(!purchaseLines.length||unique.size!==purchaseLines.length||invoice.InvoiceItem.length!==purchaseLines.length||
        new Set(invoice.InvoiceItem.map(line=>line.bomItemId)).size!==purchaseLines.length||
        invoice.InvoiceItem.some(line=>!line.isMatch||!line.bomItemId||!purchaseLines.some(p=>p.bomItemId===line.bomItemId&&p.quantity===line.quantity&&p.itemStatus==='ordered')))
        throw new ConflictError('Счёт должен однозначно покрывать все неполученные позиции заявки по количеству.');
      const already=await tx.warehouseTransaction.findFirst({where:{purchaseRequestItemId:{in:purchaseLines.map(p=>p.id)}},select:{id:true}});
      if(already)throw new ConflictError('Приход по заявке уже проведён.');
    }else{
      const ids=invoice.InvoiceItem.flatMap(line=>line.bomItemId?[line.bomItemId]:[]);
      if(ids.length&&await tx.purchaseRequestItem.findFirst({where:{bomItemId:{in:ids},PurchaseRequest:{projectId:delivery.projectId,supplierId:delivery.supplierId,status:{not:'cancelled'}}},select:{id:true}}))
        throw new ConflictError('Свяжите счёт с заявкой перед приёмкой материала.');
    }
    const invoiceLineIds=invoice.InvoiceItem.map(line=>line.id);
    if(await tx.warehouseTransaction.findFirst({where:{deliveryInvoiceItemId:{in:invoiceLineIds}},select:{id:true}}))
      throw new ConflictError('Приход по счёту уже проведён.');
    for (const item of invoice.InvoiceItem) {
      if (!item.BOMItem) continue;
      const bomItem = item.BOMItem;
      if(bomItem.BOM.projectId!==delivery.projectId)throw new ConflictError('Спецификация относится к другому заказу.');

      // Same material-identity resolution as direct purchase receipt.
      const matches=await tx.warehouseItem.findMany({where:{OR:[{name:bomItem.name},...(bomItem.article?[{article:bomItem.article}]:[])]},orderBy:{id:'asc'},take:2});
      if(matches.length>1)throw new ConflictError('Неоднозначная складская карточка.');
      let whItem=matches[0];
      if(whItem&&(whItem.unit!==bomItem.unit||(whItem.article&&bomItem.article&&whItem.article!==bomItem.article)))throw new ConflictError('Складская карточка не соответствует материалу.');
      if (!whItem) {
        whItem = await warehouse.create({
          name: bomItem.name,
          article: bomItem.article,
          unit: bomItem.unit,
          quantity: 0,
        },tx);
      }

      await warehouse.applyTransaction(whItem.id, {
        type: 'in',
        quantity: item.quantity,
        bomItemId: bomItem.id,
        notes: `Delivery ${delivery.id} from invoice ${invoice.number ?? invoice.id}`,
      },tx,now,undefined,{projectId:delivery.projectId,deliveryId:delivery.id,invoiceItemId:item.id,purchaseRequestItemId:purchaseLines.find(line=>line.bomItemId===item.bomItemId)?.id});
    }
    if(invoice.purchaseRequestId){
      const changed=await tx.purchaseRequestItem.updateMany({where:{id:{in:purchaseLines.map(line=>line.id)},itemStatus:'ordered'},data:{itemStatus:'received'}});
      if(changed.count!==purchaseLines.length)throw new ConflictError('Статус позиции изменился во время приёмки.');
      await tx.purchaseRequest.update({where:{id:invoice.purchaseRequestId},data:{status:'closed',updatedAt:now}});
    }
  }
}

const VALID_STATUSES: DeliveryStatus[] = ['pending', 'shipped', 'in_transit', 'delivered', 'cancelled'];

/** Singleton instance */
export const deliveries = new DeliveryRepository();
export default deliveries;
