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
import { createHash, randomUUID } from 'node:crypto';
import type {SessionUser} from '@/lib/auth/session';
import {freshLogisticsActor,lockLogisticsProject,logisticsProjectScope,missingLogistics,LogisticsForbidden,type LogisticsMode} from './logistics-access';
import {lockFinancialWriter} from './financial-lock-order';

import {lockOpenOrder} from './project-open';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { warehouse, warehouseQuantityMicros } from './warehouse';
import { lockProjectBomForUpdate } from './purchase-demand';
import { toKopecks } from '@/lib/finance/money';
import { postSingleAllocationOperationalCost } from './finance-cost';
import { allocateDocumentReceiptValue } from '@/lib/finance/purchase-receipt-cost';
import { isReceiptPreparationRetryable, postPurchaseItemReceiptInTx, preparePurchaseReceiptBatch, ReceiptPreparationRaceError, type PreparedPurchaseReceipt, type PurchaseReceiptInput } from './purchase-receipt';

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

type PreparedDeliveryInvoice={invoiceId:string;lines:PreparedPurchaseReceipt[]}
type InvoiceWithReceiptLines=Prisma.InvoiceGetPayload<{include:{InvoiceItem:{include:{BOMItem:{include:{BOM:{select:{projectId:true}}}}}}}}>
const MAX_BIGINT=9223372036854775807n

function deliveryReceiptLineKey(deliveryId:string,lineId:string){
  return `delivery_${createHash('sha256').update(`${deliveryId}:${lineId}`).digest('hex').slice(0,40)}`
}

function confirmedLineValueKopecks(line:{quantity:number;price:unknown;totalPrice:unknown}):bigint{
  if(line.totalPrice!==null&&line.totalPrice!==undefined){
    const total=toKopecks(line.totalPrice)
    if(total<0n||total>MAX_BIGINT)throw new ValidationError('Некорректная стоимость строки подтверждённого счёта.')
    return total
  }
  const priceKopecks=toKopecks(line.price)
  if(priceKopecks<0n)throw new ValidationError('Некорректная цена строки счёта.')
  const quantityMicros=BigInt(warehouseQuantityMicros(line.quantity))
  const value=(priceKopecks*quantityMicros+500_000n)/1_000_000n
  if(value>MAX_BIGINT)throw new ValidationError('Стоимость строки счёта превышает безопасный диапазон.')
  return value
}

export class DeliveryRepository {
  async create(data: DeliveryCreateInput,actor?:SessionUser): Promise<Delivery> {
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      if(actor)actor=await freshLogisticsActor(tx,actor.id,'procurement');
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
    actor=await freshLogisticsActor(tx,actor.id,'procurement');
    await lockFinancialWriter(tx);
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
    const run=()=>prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      // U0 user-admin advisory -> U1 User FOR UPDATE -> fresh roles before F3.
      const freshActor=await freshLogisticsActor(tx,actor.id,'procurement');
      // The delivery row and project are re-read and locked below under those fresh rights.
      const preliminary=await tx.delivery.findFirst({where:{id,Project:logisticsProjectScope(freshActor,'delivery-status')},select:{projectId:true,supplierId:true,invoiceId:true}});
      if(!preliminary)throw missingLogistics();
      await lockFinancialWriter(tx);
      const now=new Date();
      let preparedInvoice:PreparedDeliveryInvoice|null=null;
      if(newStatus==='delivered'){
        // C4 preclaims precede P8 BOM/Delivery/Project and E9 Invoice.
        await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(19261216,401)`;
        if(preliminary.invoiceId)preparedInvoice=await this.prepareDeliveryInvoice(tx,{deliveryId:id,projectId:preliminary.projectId,supplierId:preliminary.supplierId,invoiceId:preliminary.invoiceId},now,freshActor);
        await lockProjectBomForUpdate(tx,preliminary.projectId);
      }
      await tx.$queryRaw`SELECT id FROM "Delivery" WHERE id=${id} FOR UPDATE`;
      const current=await tx.delivery.findFirst({where:{id,Project:logisticsProjectScope(freshActor,'delivery-status')}});
      if(!current)throw missingLogistics();
      await lockLogisticsProject(tx,current.projectId,freshActor,'delivery-status');
      if(!VALID_TRANSITIONS[current.status as DeliveryStatus]?.includes(newStatus))throw new ConflictError('Invalid status transition: '+current.status+' → '+newStatus);
      if(newStatus==='delivered'&&preliminary.invoiceId!==current.invoiceId)throw new ReceiptPreparationRaceError('Счёт доставки изменился во время проведения; повторите операцию.');
      const updated=await tx.delivery.update({where:{id},data:{status:newStatus,updatedAt:now,...(newStatus==='delivered'?{actualDate:now}:{})}});
      if(newStatus==='delivered'&&current.invoiceId){
        if(preparedInvoice)await this.finalizeDeliveryInvoice(tx,preparedInvoice,current,now);
        else await this.updateWarehouseFromInvoice(tx,current,now);
      }
      if(newStatus==='delivered'&&current.cost!==null){
        let amountKopecks:bigint;
        try{amountKopecks=toKopecks(current.cost)}catch{throw new ValidationError('Некорректная стоимость доставки для финансового учёта.')}
        if(amountKopecks>0n){
          const posted=await postSingleAllocationOperationalCost(tx,{
            projectId:current.projectId,actorId:freshActor.id,costClass:'DELIVERY',sourceType:'DELIVERY_PERFORMED',
            sourceId:current.id,sourceRevision:1,amountKopecks,occurredAt:now,allocationId:current.costAllocationId,
          })
          if(!posted.posted)throw new ConflictError('Стоимость доставки не отнесена к распределению: укажите распределение затрат в доставке до завершения.')
        }
      }
      return updated;
    },{isolationLevel:'ReadCommitted'});
    if(newStatus!=='delivered')return run();
    for(let attempt=0;attempt<4;attempt++){
      try{return await run()}catch(error){
        if(attempt<3&&isReceiptPreparationRetryable(error)){await new Promise(resolve=>setTimeout(resolve,50*(attempt+1)));continue}
        throw error;
      }
    }
    throw new ConflictError('Не удалось завершить приёмку по доставке; повторите операцию.');
  }

  private async prepareDeliveryInvoice(tx:Prisma.TransactionClient,delivery:{deliveryId:string;projectId:string;supplierId:string;invoiceId:string},now:Date,actor:SessionUser):Promise<PreparedDeliveryInvoice|null>{
    const invoice=await tx.invoice.findUnique({where:{id:delivery.invoiceId},include:{InvoiceItem:{include:{BOMItem:{include:{BOM:{select:{projectId:true}}}}}}}});
    if(!invoice)throw new NotFoundError('Invoice not found');
    if(invoice.projectId!==delivery.projectId||invoice.supplierId!==delivery.supplierId)throw new ConflictError('Счёт не соответствует доставке.');
    if(!invoice.purchaseRequestId)return null;
    if(invoice.status!=='approved')throw new ConflictError('Сначала одобрите связанный счёт.');
    const inputs=await this.buildDeliveryReceiptInputs(tx,invoice,delivery.deliveryId,now);
    return {invoiceId:invoice.id,lines:await preparePurchaseReceiptBatch(tx,inputs,actor)};
  }

  private async buildDeliveryReceiptInputs(tx:Prisma.TransactionClient,invoice:InvoiceWithReceiptLines,deliveryId:string,now:Date):Promise<PurchaseReceiptInput[]>{
    const requestId=invoice.purchaseRequestId;
    if(!requestId)throw new ConflictError('Связанный счёт не содержит заявки.');
    const request=await tx.purchaseRequest.findUnique({where:{id:requestId},select:{projectId:true,supplierId:true,status:true}});
    if(!request||request.projectId!==invoice.projectId||request.supplierId!==invoice.supplierId)throw new ConflictError('Счёт не соответствует заявке.');
    if(!['sent','responded','partial'].includes(request.status))throw new ConflictError('Заявка не готова к приёмке.');
    const requestLines=await tx.purchaseRequestItem.findMany({where:{requestId},select:{id:true,bomItemId:true,itemStatus:true,quantity:true,receivedQuantityMicros:true}});
    if(!requestLines.length)throw new ConflictError('Заявка не содержит позиций для приёмки.');
    const byBom=new Map(requestLines.map(line=>[line.bomItemId,line]));
    const inputs:PurchaseReceiptInput[]=[];
    for(const line of invoice.InvoiceItem){
      if(!line.isMatch||!line.bomItemId||!line.BOMItem||line.BOMItem.BOM.projectId!==invoice.projectId)
        throw new ConflictError('Счёт должен однозначно покрывать неполученные позиции заявки.');
      const requestLine=byBom.get(line.bomItemId);
      if(!requestLine)throw new ConflictError('Позиция счёта не найдена в связанной заявке.');
      if(requestLine.itemStatus==='received')throw new ConflictError('Позиция заявки уже получена.');
      const quantityMicros=BigInt(warehouseQuantityMicros(line.quantity));
      const orderedMicros=BigInt(Math.round(requestLine.quantity*1_000_000));
      if(quantityMicros>orderedMicros-requestLine.receivedQuantityMicros)throw new ConflictError('Количество счёта превышает неполученный остаток заявки.');
      const previous=await tx.purchaseItemReceipt.aggregate({where:{invoiceLineId:line.id},_sum:{quantityMicros:true}});
      const previousReceivedMicros=previous._sum.quantityMicros??0n;
      if(previousReceivedMicros!==0n)throw new ConflictError('Строка счёта уже имеет проведённые приёмки; требуется сверка.');
      const documentValueKopecks=confirmedLineValueKopecks(line);
      const valueKopecks=allocateDocumentReceiptValue({documentValueKopecks,documentQuantityMicros:quantityMicros,previousReceivedMicros,receiptQuantityMicros:quantityMicros});
      inputs.push({purchaseRequestItemId:requestLine.id,requestKey:deliveryReceiptLineKey(deliveryId,line.id),quantityMicros,valueKopecks,businessDate:now,sourceDocumentRef:invoice.number??invoice.invoiceNumber??undefined,sourceKind:'DELIVERY',deliveryId,invoiceLineId:line.id});
    }
    if(!inputs.length)throw new ConflictError('Счёт не содержит строк для приёмки.');
    return inputs;
  }

  private async finalizeDeliveryInvoice(tx:Prisma.TransactionClient,preparedInvoice:PreparedDeliveryInvoice,delivery:Delivery,now:Date):Promise<void>{
    if(preparedInvoice.invoiceId!==delivery.invoiceId)throw new ReceiptPreparationRaceError('Счёт доставки изменился во время приёмки; повторите операцию.');
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id=${preparedInvoice.invoiceId} FOR UPDATE`;
    const invoice=await tx.invoice.findUnique({where:{id:preparedInvoice.invoiceId},include:{InvoiceItem:{include:{BOMItem:{include:{BOM:{select:{projectId:true}}}}}}}});
    if(!invoice)throw new NotFoundError('Invoice not found');
    if(invoice.projectId!==delivery.projectId||invoice.supplierId!==delivery.supplierId)throw new ConflictError('Счёт не соответствует доставке.');
    if(invoice.status!=='approved'||!invoice.purchaseRequestId)throw new ConflictError('Счёт не готов к приёмке.');
    const expected=await this.buildDeliveryReceiptInputs(tx,invoice,delivery.id,now);
    const byLine=new Map(expected.map(line=>[line.invoiceLineId!,line]));
    if(byLine.size!==preparedInvoice.lines.length)throw new ReceiptPreparationRaceError('Состав строк счёта изменился во время приёмки; повторите операцию.');
    for(const prepared of preparedInvoice.lines){
      if(prepared.replayed)throw new ReceiptPreparationRaceError('Строка счёта уже проведена; повторите проверку доставки.');
      const input=prepared.input,expectedLine=byLine.get(input.invoiceLineId!);
      if(!expectedLine||expectedLine.requestKey!==input.requestKey||expectedLine.purchaseRequestItemId!==input.purchaseRequestItemId||
        expectedLine.quantityMicros!==input.quantityMicros||expectedLine.valueKopecks!==input.valueKopecks||
        (expectedLine.sourceDocumentRef??null)!==input.sourceDocumentRef)
        throw new ReceiptPreparationRaceError('Данные подтверждённой строки счёта изменились во время приёмки; повторите операцию.');
    }
    for(const prepared of preparedInvoice.lines)await postPurchaseItemReceiptInTx(tx,prepared);
    const items=await tx.purchaseRequestItem.findMany({where:{requestId:invoice.purchaseRequestId},select:{itemStatus:true}});
    await tx.purchaseRequest.update({where:{id:invoice.purchaseRequestId},data:{status:items.every(item=>item.itemStatus==='received')?'closed':'partial',updatedAt:now}});
  }

  private async updateWarehouseFromInvoice(tx:Prisma.TransactionClient,delivery:Delivery,now:Date):Promise<void> {
    await tx.$queryRaw`SELECT id FROM "Invoice" WHERE id=${delivery.invoiceId!} FOR UPDATE`;
    const invoice = await tx.invoice.findUnique({
      where: { id: delivery.invoiceId! },
      include: { InvoiceItem: { include: { BOMItem: {include:{BOM:{select:{projectId:true}}}} } } },
    });
    if (!invoice) throw new NotFoundError('Invoice not found');
    if(invoice.projectId!==delivery.projectId||invoice.supplierId!==delivery.supplierId)throw new ConflictError('Счёт не соответствует доставке.');
    if(invoice.purchaseRequestId)throw new ConflictError('Связанный счёт должен проводиться через FIN-B.2 журнал приёмки.');
    {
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
      },tx,now,undefined,{projectId:delivery.projectId,deliveryId:delivery.id,invoiceItemId:item.id});
    }
  }
}

const VALID_STATUSES: DeliveryStatus[] = ['pending', 'shipped', 'in_transit', 'delivered', 'cancelled'];

/** Singleton instance */
export const deliveries = new DeliveryRepository();
export default deliveries;
