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
import {lockLogisticsProject} from './logistics-access';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { warehouse } from './warehouse';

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
  estimatedDate?: Date | null;
  notes?: string | null;
};

export type DeliveryWithRelations = Delivery & {
  Counterparty?: Counterparty | null;
  Project?: Project | null;
  Invoice?: Invoice | null;
};

export class DeliveryRepository {
  async create(data: DeliveryCreateInput): Promise<Delivery> {
    return prisma.delivery.create({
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
        estimatedDate: data.estimatedDate,
        notes: data.notes,
        updatedAt: new Date(),
      },
    });
  }

  async findById(id: string): Promise<DeliveryWithRelations | null> {
    return prisma.delivery.findUnique({
      where: { id },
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
    const current=await tx.delivery.findUnique({where:{id}});
    if(!current)throw new NotFoundError('Delivery not found');
    await lockLogisticsProject(tx,current.projectId,actor,'metadata');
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
      await tx.$queryRaw`SELECT id FROM "Delivery" WHERE id=${id} FOR UPDATE`;
      const current=await tx.delivery.findUnique({where:{id}});
      if(!current)throw new NotFoundError('Delivery not found');
      await lockLogisticsProject(tx,current.projectId,actor,'delivery-status');
      if(!VALID_TRANSITIONS[current.status as DeliveryStatus]?.includes(newStatus))throw new ConflictError('Invalid status transition: '+current.status+' → '+newStatus);
      const now=new Date();
      const updated=await tx.delivery.update({where:{id},data:{status:newStatus,updatedAt:now,...(newStatus==='delivered'?{actualDate:now}:{})}});
      if(newStatus==='delivered'&&current.invoiceId)await this.updateWarehouseFromInvoice(tx,current,now);
      return updated;
    },{isolationLevel:'ReadCommitted'});
  }

  private async updateWarehouseFromInvoice(tx:Prisma.TransactionClient,delivery:Delivery,now:Date):Promise<void> {
    const invoice = await tx.invoice.findUnique({
      where: { id: delivery.invoiceId! },
      include: { InvoiceItem: { include: { BOMItem: {include:{BOM:{select:{projectId:true}}}} } } },
    });
    if (!invoice) throw new NotFoundError('Invoice not found');
    if(invoice.projectId!==delivery.projectId||invoice.supplierId!==delivery.supplierId)throw new ConflictError('Счёт не соответствует доставке.');

    for (const item of invoice.InvoiceItem) {
      if (!item.BOMItem) continue;
      const bomItem = item.BOMItem;
      if(bomItem.BOM.projectId!==delivery.projectId)throw new ConflictError('Спецификация относится к другому заказу.');

      // find-or-create a matching WarehouseItem (by article, then name)
      let whItem = null;
      if (bomItem.article) {
        whItem = await tx.warehouseItem.findFirst({ where: { article: bomItem.article } });
      }
      if (!whItem) {
        whItem = await tx.warehouseItem.findFirst({ where: { name: bomItem.name } });
      }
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
