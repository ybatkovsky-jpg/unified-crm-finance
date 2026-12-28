import { lockFinancialWriter } from './financial-lock-order'
import {canIssueProductionMaterials} from './production-material-policy';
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
import { createHash, randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError, PostingForbidden } from './errors';
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor';
import { hasSection } from '@/lib/auth/roles';
import { lockBom, lockBomRows } from './bom-guard';
import { postInventoryIssue, postInventoryReceipt, preclaimInventoryMovement } from './inventory-valuation';
import { postWorkshopWipIssue } from './workshop-wip';

export { NotFoundError, ValidationError } from './errors';

export type WarehouseTransactionType = 'in' | 'out' | 'reserve' | 'release';

const VALID_TYPES: WarehouseTransactionType[] = ['in', 'out', 'reserve', 'release'];
const QUANTITY_SCALE = 1_000_000;
const WAREHOUSE_OPERATION = 'warehouse:transaction';
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

function quantityMicros(value: unknown, label = 'quantity', allowZero = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || (!allowZero && value === 0)) {
    throw new ValidationError(`Некорректное количество: ${label}.`);
  }
  const scaled = value * QUANTITY_SCALE;
  const micros = Math.round(scaled);
  // Strict boundary: the represented quantity must round-trip exactly through
  // integer micros. No tolerance growing with magnitude, so 1e9+5e-7 cannot
  // masquerade as a six-decimal value via floating-point rounding.
  if (micros < (allowZero ? 0 : 1) || !Number.isSafeInteger(micros) || micros / QUANTITY_SCALE !== value) {
    throw new ValidationError(`Некорректное количество: ${label} (не более 6 знаков после запятой).`);
  }
  return micros;
}

/** Safe integer micro-unit boundary used by warehouse stock arithmetic. */
export function microsToQuantity(micros: number): number {
  if (!Number.isSafeInteger(micros)) throw new ConflictError('Переполнение складского количества.');
  const value = micros / QUANTITY_SCALE;
  if (!Number.isFinite(value) || Math.round(value * QUANTITY_SCALE) !== micros) throw new ConflictError('Количество вне безопасного диапазона точности.');
  return value;
}

/** Guard every intermediate nonnegative micro-unit sum, not only the final balance. */
export function safeAddMicros(a: number, b: number): number {
  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b) || a < 0 || b < 0) throw new ConflictError('Некорректная целочисленная сумма складского количества.');
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new ConflictError('Переполнение суммы складского количества.');
  return sum;
}

/** Exact sum of stored quantity values: parse each to micros, then integer-add safely. */
export function sumWarehouseQuantitiesMicros(values: number[], label = 'warehouse quantity'): number {
  return values.reduce((sum, value) => safeAddMicros(sum, quantityMicros(value, label, true)), 0);
}

export function warehouseQuantityMicros(value: unknown, allowZero = false): number {
  return quantityMicros(value, 'quantity', allowZero);
}

export function selectIssueReservations<T extends {bomItemId:string|null;projectId:string|null;productionId?:string|null}>(rows:T[],bomItemId:string,projectId:string|undefined,productionId?:string):T[]{
 return rows.filter(r=>r.bomItemId===bomItemId&&r.projectId===projectId&&(!r.productionId||r.productionId===productionId)).sort((a,b)=>Number(!!b.productionId)-Number(!!a.productionId))
}

export type ManualReservationRow = { id: string; source: string; remaining: number; createdAt: Date };

/** FIFO allocation over manual reservation ledger rows; UUID only breaks equal timestamps. */
export function allocateManualReservationsFifo(rows: ManualReservationRow[], requestedMicros: number): Array<{ id: string; remainingM: number; usedM: number }> {
  if (!Number.isSafeInteger(requestedMicros) || requestedMicros <= 0) throw new ValidationError('Некорректное количество освобождения.');
  const manual = rows.filter(r => r.source === 'manual' && r.remaining > 0)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id));
  const total = manual.reduce((sum, r) => safeAddMicros(sum, quantityMicros(r.remaining, 'reservation remaining', true)), 0);
  if (requestedMicros > total) throw new ValidationError('Недостаточно ручного резерва для освобождения.');
  let needed = requestedMicros; const out: Array<{ id: string; remainingM: number; usedM: number }> = [];
  for (const r of manual) {
    const remainingM = quantityMicros(r.remaining, 'reservation remaining', true);
    const usedM = Math.min(needed, remainingM);
    if (usedM > 0) { out.push({ id: r.id, remainingM, usedM }); needed -= usedM; }
    if (needed === 0) break;
  }
  if (needed !== 0) throw new ConflictError('Не удалось распределить ручной резерв.');
  return out;
}

async function assertUniqueArticle(tx: Pick<Prisma.TransactionClient, '$queryRaw'>, article: string | null | undefined, excludeId?: string) {
  const normalized = typeof article === 'string' ? article.trim() : '';
  if (!normalized) return;
  const rows = excludeId
    ? await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "WarehouseItem" WHERE lower(btrim("article"))=lower(btrim(${normalized})) AND id<>${excludeId} LIMIT 1`
    : await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "WarehouseItem" WHERE lower(btrim("article"))=lower(btrim(${normalized})) LIMIT 1`;
  if (rows.length) throw new ConflictError('Артикул уже используется другой складской карточкой.');
}

export type WarehouseApplyContext = { actorId: string; idempotencyKey?: string; valuation?: { entryKey?: string; valueKopecks?: bigint; businessDate?: Date; preclaim?: Awaited<ReturnType<typeof preclaimInventoryMovement>> }; authorizeSession?: (tx: Prisma.TransactionClient) => Promise<void>; authorizeObject?: (tx: Prisma.TransactionClient) => Promise<void> };
export function warehouseValuedTransactionId(actorId:string,key:string){return `warehouse:${createHash('sha256').update(`${actorId}:${key}`).digest('hex').slice(0,40)}`}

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
  /** Stable caller-supplied id for a receipt-created card. */
  id?: string;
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

  async create(data: WarehouseItemCreateInput, tx: Prisma.TransactionClient = prisma as unknown as Prisma.TransactionClient, actorId?: string): Promise<WarehouseItem> {
    const quantity = microsToQuantity(quantityMicros(data.quantity ?? 0, 'quantity', true));
    const reservedQty = data.reservedQty ?? 0;
    if (typeof reservedQty !== 'number' || !Number.isFinite(reservedQty) || reservedQty !== 0) {
      throw new ValidationError('Начальный резерв задавайте отдельной операцией с ответственным и основанием.');
    }
    if (typeof (data.minQuantity ?? 0) !== 'number' || !Number.isFinite(data.minQuantity ?? 0) || (data.minQuantity ?? 0) < 0) {
      throw new ValidationError('Некорректный минимальный остаток.');
    }
  const run = async (client: Prisma.TransactionClient) => {
  // REL-03-FINAL-HARDENING (SEC102): fresh U0/U1 re-check when called from an API route.
  if (actorId !== undefined) {
  const fresh = await lockFreshActorForUpdate(client, actorId);
  if (!fresh || !hasSection(fresh.roleCodes, 'procurement') ||
    !fresh.roleCodes.some(role => ['admin', 'director', 'supply', 'storekeeper', 'technologist'].includes(role))) {
    throw new PostingForbidden('Недостаточно полномочий.');
  }
  }
  if (quantity > 0) await lockFinancialWriter(client);
      await assertUniqueArticle(client, data.article);
      const created = await client.warehouseItem.create({
        data: {
          id: data.id ?? randomUUID(), name: data.name, article: data.article ?? null, category: data.category ?? null,
          quantity: 0, reservedQty: 0, availableQty: 0, minQuantity: data.minQuantity ?? 0,
          unit: data.unit ?? 'шт', location: data.location ?? null, updatedAt: new Date(),
        },
      });
      if (quantity > 0) {
        const opened = await this.applyTransaction(created.id, { type: 'in', quantity, notes: 'Начальный остаток' }, client, undefined, undefined, undefined, { actorId: 'system:opening' });
        return opened.item;
      }
      return created;
    };
    return tx === (prisma as unknown as Prisma.TransactionClient) ? prisma.$transaction(client => run(client as unknown as Prisma.TransactionClient), { isolationLevel: 'ReadCommitted' }) : run(tx);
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
    return prisma.$transaction(async tx => {
      const client = tx as unknown as Prisma.TransactionClient;
      if (data.article !== undefined) await assertUniqueArticle(client, data.article, id);
      return client.warehouseItem.update({ where: { id }, data: { ...data, updatedAt: new Date() } });
    });
  }

  async delete(id: string): Promise<WarehouseItem> {
    return prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id = ${id} FOR UPDATE`;
      const history = await tx.warehouseTransaction.count({ where: { warehouseItemId: id } });
      const reservations = await tx.warehouseReservation.count({ where: { warehouseItemId: id } });
      if (history > 0 || reservations > 0) {
        throw new ConflictError('Нельзя удалить складскую карточку с историей движений или связанными резервами.');
      }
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
    deliveryReceipt?: {projectId:string;deliveryId:string;invoiceItemId:string;purchaseRequestItemId?:string},
    context?: WarehouseApplyContext,
  ): Promise<{ item: WarehouseItem; transaction: WarehouseTransaction }> {
    if (!VALID_TYPES.includes(input.type)) {
      throw new ValidationError(`Invalid transaction type: ${input.type}`);
    }
    quantityMicros(input.quantity);
    if (context?.idempotencyKey !== undefined && !IDEMPOTENCY_KEY_RE.test(context.idempotencyKey)) throw new ValidationError('Некорректный ключ идемпотентности.');
    if ((context?.idempotencyKey !== undefined) !== (context?.idempotencyKey !== undefined && !!context?.actorId)) throw new ValidationError('Некорректный контекст идемпотентности.');
    const requestHash = context?.idempotencyKey ? createHash('sha256').update(JSON.stringify({
      warehouseItemId: itemId, type: input.type, quantity: input.quantity,
      bomItemId: input.bomItemId ?? null, productionId: input.productionId ?? null, notes: input.notes ?? null,
    })).digest('hex') : null;

    if(input.productionId&&(input.type!=='out'||!input.bomItemId))throw new ValidationError('Наряд допустим только при списании по спецификации.');
    if(input.type==='out'&&input.productionId&&!context?.actorId)throw new ValidationError('Для передачи в производство требуется исполнитель.');
    if ((receipt || deliveryReceipt) && (input.type !== 'in' || !input.bomItemId || !existingTx || (receipt && deliveryReceipt))) {
      throw new ValidationError('Некорректная трассировка прихода.');
    }
    const apply=async (tx: Prisma.TransactionClient) => {
      await context?.authorizeSession?.(tx);
      await lockFinancialWriter(tx);
      // FIN-B.1: claim valuation command after F3 but before any Project/BOM/WarehouseItem lock.
      const transactionId=context?.idempotencyKey?warehouseValuedTransactionId(context.actorId,context.idempotencyKey):randomUUID();
      const valuation=await tx.inventoryValuation.findUnique({where:{warehouseItemId:itemId},select:{status:true}});
      const activeValuation=valuation?.status==='ACTIVE';
      let valuationPreclaim: Awaited<ReturnType<typeof preclaimInventoryMovement>>|undefined=context?.valuation?.preclaim;
      if(activeValuation&&(input.type==='in'||input.type==='out')&&!valuationPreclaim){
        if(!context?.actorId)throw new ValidationError('Для стоимостной складской операции требуется исполнитель.');
        const entryKey=context.valuation?.entryKey??context.idempotencyKey??`warehouse:${transactionId}`;
        if(input.type==='in'&&context.valuation?.valueKopecks===undefined)throw new ValidationError('Для прихода активного стоимостного учёта укажите подтверждённую стоимость.');
        valuationPreclaim=await preclaimInventoryMovement(tx,{kind:input.type==='in'?'RECEIPT':'ISSUE',warehouseItemId:itemId,warehouseTransactionId:transactionId,actorId:context.actorId,entryKey,valueKopecks:input.type==='in'?context.valuation?.valueKopecks:undefined,businessDate:context.valuation?.businessDate??effectiveDate});
        if(valuationPreclaim.replay){
          // Replay is not an authorization bypass: recheck live object access before returning the prior movement.
          await context?.authorizeObject?.(tx);
          const prior=await tx.warehouseTransaction.findUnique({where:{id:String(valuationPreclaim.result?.warehouseTransactionId)}});
          const current=await tx.warehouseItem.findUnique({where:{id:itemId}});
          if(!prior||!current)throw new ConflictError('Повтор стоимостной складской команды не найден.');
          if(context?.idempotencyKey){
            const record=await tx.warehouseOperationIdempotency.findUnique({where:{actorId_operation_idempotencyKey:{actorId:context.actorId!,operation:WAREHOUSE_OPERATION,idempotencyKey:context.idempotencyKey}}});
            if(!record||record.requestHash!==requestHash||record.transactionId!==prior.id)throw new ConflictError('Ключ идемпотентности уже использован с другим содержимым операции.');
          }
          return {item:current,transaction:prior};
        }
      }
      if(valuationPreclaim&&(!activeValuation||(input.type!=='in'&&input.type!=='out')))throw new ConflictError('Предзаявленная стоимостная команда не соответствует операции.');
      await context?.authorizeObject?.(tx);
      const readReplay = async () => {
        if (!context?.idempotencyKey) return null;
        const record = await tx.warehouseOperationIdempotency.findUnique({ where: { actorId_operation_idempotencyKey: { actorId: context.actorId, operation: WAREHOUSE_OPERATION, idempotencyKey: context.idempotencyKey } } });
        if (!record) return null;
        if (record.requestHash !== requestHash) throw new ConflictError('Ключ идемпотентности уже использован с другим содержимым операции.');
        if (!record.transactionId) throw new ConflictError('Операция с этим ключом идемпотентности не найдена.');
        const transaction = await tx.warehouseTransaction.findUnique({ where: { id: record.transactionId } });
        const item = await tx.warehouseItem.findUnique({ where: { id: itemId } });
        if (!transaction || !item) throw new ConflictError('Операция с этим ключом идемпотентности не найдена.');
        return { item, transaction };
      };
      const earlyReplay = await readReplay(); if (earlyReplay) return earlyReplay;
      if(input.type==='out'&&input.productionId&&!activeValuation)throw new ConflictError('Для передачи в производство активируйте стоимостной учёт складской позиции (B1 OPENING).');
      // Serialize all BOM-linked issues across stock cards on the same
      // BOM lock used by obligation triggers; recheck write authorization
      // inside the transaction. Production lock precedes project lock.
      let issuePart: {id:string;bomId:string}|null=null;
      if(input.type==='out'&&input.bomItemId){
        issuePart=await tx.bOMItem.findUnique({where:{id:input.bomItemId},select:{id:true,bomId:true}});
        if(!issuePart)throw new NotFoundError('Строка спецификации не найдена.');
        if(input.productionId)await tx.$queryRaw`SELECT id FROM "Production" WHERE id=${input.productionId} FOR UPDATE`;
        if(context?.authorizeObject) await lockBomRows(tx,issuePart.bomId);
        else await lockBom(tx,issuePart.bomId);
      }
      await tx.$queryRaw`SELECT id FROM "WarehouseItem" WHERE id = ${itemId} FOR UPDATE`;
      const item = await tx.warehouseItem.findUnique({ where: { id: itemId } });
      if (!item) throw new NotFoundError('WarehouseItem not found');
      // A same-key concurrent operation may have committed while this tx waited for the item lock.
      const afterLockReplay = await readReplay(); if (afterLockReplay) return afterLockReplay;

      // All stock arithmetic is performed in safe integer micro units. Float
      // values from PostgreSQL are converted/validated only at the boundary.
      const inputM = quantityMicros(input.quantity);
      let quantityM = quantityMicros(item.quantity, 'quantity', true);
      let reservedM = quantityMicros(item.reservedQty, 'reservedQty', true);
      let availableM = quantityMicros(item.availableQty, 'availableQty', true);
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
          if(!canIssueProductionMaterials(production))
            throw new ConflictError('Наряд не готов к списанию наших материалов.');
          const allocation=await tx.productionMaterialAllocation.findUnique({where:{productionId_bomItemId:{productionId:input.productionId,bomItemId:input.bomItemId!}}});
          if(!allocation)throw new ConflictError('Потребность наряда не распределена.');
          const ownIssues=await tx.warehouseTransaction.findMany({where:{productionId:input.productionId,bomItemId:input.bomItemId,type:'out'},select:{quantity:true}});
          if(BigInt(safeAddMicros(sumWarehouseQuantitiesMicros(ownIssues.map(r=>r.quantity)),inputM))>allocation.quantityMicros)throw new ConflictError('Списание превышает выделенную потребность наряда.');
        }
        // OPS-FIX-02G.2: never aggregate Float quantities in PostgreSQL.
        // PostgreSQL sum(0.1::float8 + 0.2::float8) = 0.30000000000000004,
        // which strict micro parsing would reject on a valid third writeoff.
        // Read stored values, normalize each to safe integer micros, then add exactly.
        const usedRows=await tx.warehouseTransaction.findMany({where:{type:'out',bomItemId:input.bomItemId},select:{quantity:true}});
        const usedM = sumWarehouseQuantitiesMicros(usedRows.map(row => row.quantity), 'used specification quantity');
        if (safeAddMicros(usedM, inputM) > quantityMicros(specification.quantity, 'specification quantity', true))
          throw new ConflictError('Превышено количество по спецификации с учётом предыдущих списаний.');
      }

      const reservations=await tx.warehouseReservation.findMany({where:{warehouseItemId:itemId,remaining:{gt:0}},orderBy:[{createdAt:'asc'},{id:'asc'}]});
      const reservationM = (r: { remaining: number }) => quantityMicros(r.remaining, 'reservation remaining', true);
      const addressed=reservations.filter(r=>r.source!=='manual').reduce((sum,r)=>safeAddMicros(sum,reservationM(r)),0);
      if(addressed>reservedM)throw new ConflictError('Складской резерв требует сверки.');
      let reservation=input.reservationId?await tx.warehouseReservation.findUnique({where:{id:input.reservationId}}):null;
      if(input.reservationId&&(!reservation||reservation.warehouseItemId!==itemId||reservation.bomItemId!==input.bomItemId))throw new ConflictError('Резерв не соответствует материалу.');
      let manualRelease: Array<{ id: string; remainingM: number; usedM: number }> = [];
      if(input.type==='reserve'&&!reservation){
        if(input.bomItemId)throw new ValidationError('Адресный резерв создаётся вместе с заявкой.');
        if(!context?.actorId||!input.notes?.trim())throw new ValidationError('Для ручного резерва укажите ответственного и основание (notes).');
        reservation=await tx.warehouseReservation.create({data:{id:randomUUID(),warehouseItemId:itemId,projectId:null,bomItemId:null,quantity:microsToQuantity(inputM),remaining:0,source:'manual',createdBy:context.actorId,reason:input.notes.trim()}});
      }
      if(input.type==='release'&&!reservation){
        if(input.bomItemId)throw new ValidationError('Укажите адресный резерв.');
        manualRelease=allocateManualReservationsFifo(reservations,inputM);
      }
      if(input.type==='release'&&reservation&&inputM>quantityMicros(reservation.remaining,'reservation remaining',true))throw new ConflictError('Резерв уже освобождён или количество превышено.');
      if(input.type==='release'&&!reservation&&inputM>reservedM-addressed)throw new ValidationError('Нельзя освобождать адресный резерв без его идентификатора.');
      if(input.type==='out'&&input.bomItemId){
        const own=selectIssueReservations(reservations,input.bomItemId,specification?.BOM.projectId,input.productionId).filter(r=>!input.productionId||r.productionId===input.productionId);
        if(input.productionId&&inputM>own.reduce((sum,r)=>safeAddMicros(sum,reservationM(r)),0))throw new ConflictError('Недостаточно собственного резерва наряда на этой складской позиции.');
        const usable=own.reduce((sum,r)=>safeAddMicros(sum,reservationM(r)),0);
        if(inputM>safeAddMicros(availableM,usable))throw new ValidationError('Insufficient available stock including own reservation');
        let neededM=inputM;
        for(const r of own){
          const remainingM=reservationM(r);const usedM=Math.min(neededM,remainingM);
          if(usedM<=0)break;
          await tx.warehouseReservation.update({where:{id:r.id},data:{remaining:microsToQuantity(remainingM-usedM)}});
          await tx.warehouseTransaction.create({data:{id:randomUUID(),warehouseItemId:itemId,projectId:r.projectId,bomItemId:r.bomItemId,reservationId:r.id,productionId:r.productionId,type:'release',quantity:microsToQuantity(usedM),notes:'Освобождение при списании'}});
          reservedM-=usedM;availableM=safeAddMicros(availableM,usedM);neededM-=usedM;
        }
      }
      switch (input.type) {
        case 'in':
          quantityM = safeAddMicros(quantityM,inputM);
          availableM = safeAddMicros(availableM,inputM);
          break;
        case 'out':
          if (availableM < inputM) {
            throw new ValidationError(
              `Insufficient available stock: have ${microsToQuantity(availableM)}, need ${input.quantity}`
            );
          }
          quantityM -= inputM;
          availableM -= inputM;
          break;
        case 'reserve':
          if (availableM < inputM) {
            throw new ValidationError(
              `Insufficient available stock to reserve: have ${microsToQuantity(availableM)}, need ${input.quantity}`
            );
          }
          reservedM = safeAddMicros(reservedM,inputM);
          availableM -= inputM;
          break;
        case 'release':
          if (reservedM < inputM) {
            throw new ValidationError(
              `Insufficient reserved stock to release: have ${microsToQuantity(reservedM)}, need ${input.quantity}`
            );
          }
          reservedM -= inputM;
          availableM = safeAddMicros(availableM,inputM);
          if(reservation)await tx.warehouseReservation.update({where:{id:reservation.id},data:{remaining:microsToQuantity(quantityMicros(reservation.remaining,'reservation remaining',true)-inputM)}});
          else for(const part of manualRelease)await tx.warehouseReservation.update({where:{id:part.id},data:{remaining:microsToQuantity(part.remainingM-part.usedM)}});
          break;
      }
      if(input.type==='reserve'&&reservation?.source==='manual')await tx.warehouseReservation.update({where:{id:reservation.id},data:{remaining:microsToQuantity(inputM)}});

      if(![quantityM,reservedM,availableM].every(Number.isSafeInteger)||quantityM<0||reservedM<0||availableM<0)throw new ConflictError('Некорректный складской остаток.');
      if(quantityM-reservedM!==availableM)throw new ConflictError('Нарушена формула складского остатка.');
      const updated = await tx.warehouseItem.update({
        where: { id: itemId },
        data: { quantity: microsToQuantity(quantityM), reservedQty: microsToQuantity(reservedM), availableQty: microsToQuantity(availableM), updatedAt: new Date() },
      });

      const transaction = await tx.warehouseTransaction.create({
        data: {
          id: transactionId,
          warehouseItemId: itemId,
          bomItemId: input.bomItemId,
          projectId: deliveryReceipt?.projectId ?? receipt?.projectId ?? reservation?.projectId ?? specification?.BOM.projectId,
          // Manual reservations are a global stock pool, not project-bound history.
          // Keep their movements in the general (visible) warehouse history; the
          // ledger row still carries source/createdBy/reason.
          reservationId: reservation && reservation.source !== 'manual' ? reservation.id : undefined,
          productionId: input.productionId ?? reservation?.productionId,
          unitCost: receipt ? receipt.unitCost : specification ? Number(specification.price) : undefined,
          purchaseRequestItemId: receipt?.purchaseRequestItemId ?? deliveryReceipt?.purchaseRequestItemId,
          deliveryId:deliveryReceipt?.deliveryId,
          deliveryInvoiceItemId:deliveryReceipt?.invoiceItemId,
          type: input.type,
          quantity: microsToQuantity(inputM),
          notes: input.notes,
          ...(effectiveDate?{createdAt:effectiveDate}:{}),
        },
      });
      if(valuationPreclaim){
        if(input.type==='in')await postInventoryReceipt(tx,{warehouseItemId:itemId,warehouseTransactionId:transaction.id,actorId:context!.actorId,entryKey:context!.valuation?.entryKey??context!.idempotencyKey??`warehouse:${transactionId}`,valueKopecks:context!.valuation!.valueKopecks!,businessDate:context!.valuation?.businessDate??effectiveDate,preclaim:valuationPreclaim});
        else {
          const issue=await postInventoryIssue(tx,{warehouseItemId:itemId,warehouseTransactionId:transaction.id,actorId:context!.actorId,entryKey:context!.valuation?.entryKey??context!.idempotencyKey??`warehouse:${transactionId}`,businessDate:context!.valuation?.businessDate??effectiveDate,preclaim:valuationPreclaim});
          if(input.productionId)await postWorkshopWipIssue(tx,{warehouseTransactionId:transaction.id,inventoryValuationLedgerId:issue.ledgerId,actorId:context!.actorId});
        }
      }
      if (context?.idempotencyKey) {
        await tx.warehouseOperationIdempotency.create({ data: {
          id: randomUUID(), actorId: context.actorId, operation: WAREHOUSE_OPERATION,
          idempotencyKey: context.idempotencyKey, requestHash: requestHash!,
          warehouseItemId: itemId, transactionId: transaction.id,
        } });
      }

      return { item: updated, transaction };
    };
    try {
      return existingTx?await apply(existingTx):await prisma.$transaction(tx=>apply(tx as unknown as Prisma.TransactionClient));
    } catch (error) {
      if (context?.idempotencyKey && (error as { code?: string }).code === 'P2002') {
        if(context.authorizeSession || context.authorizeObject) return prisma.$transaction(tx=>apply(tx as unknown as Prisma.TransactionClient));
        const record = await prisma.warehouseOperationIdempotency.findUnique({ where: { actorId_operation_idempotencyKey: { actorId: context.actorId, operation: WAREHOUSE_OPERATION, idempotencyKey: context.idempotencyKey } } });
        if (record) {
          if (record.requestHash !== requestHash) throw new ConflictError('Ключ идемпотентности уже использован с другим содержимым операции.');
          if (record.transactionId) {
            const [transaction, item] = await Promise.all([prisma.warehouseTransaction.findUnique({ where: { id: record.transactionId } }), prisma.warehouseItem.findUnique({ where: { id: itemId } })]);
            if (transaction && item) return { item, transaction };
          }
        }
      }
      throw error;
    }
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
