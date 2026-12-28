import {lockFinancePosting} from './finance-posting-access'
import { prisma } from './prisma';
import type { CashFlowPayment, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { validBudgetAmount } from './budget-validation';
import { assertPlanTransition, paymentTypes, type PaymentPlanInput, type PaymentType } from './cashflow-validation';

export type CashFlowPaymentCreateInput = PaymentPlanInput;
export type CashFlowPaymentUpdateInput = Partial<PaymentPlanInput>;
export interface CashFlowPaymentFilters {
  projectId?: string; counterpartyId?: string; status?: string; type?: string;
  dateFrom?: string; dateTo?: string; dueBefore?: string;
}
type Scope = { managerId?: string; includeOrg?: boolean };
type Tx = Prisma.TransactionClient;
const relations = { Project: { select: { id: true, name: true } }, Counterparty: { select: { id: true, name: true } } } as const;
function scopeWhere(scope?: Scope): Prisma.CashFlowPaymentWhereInput {
  const project = { deletedAt: null, ...(scope?.managerId ? { managerId: scope.managerId } : {}) };
  return scope?.managerId || scope?.includeOrg === false ? { Project: project } : { OR: [{ projectId: null }, { Project: project }] };
}
function filteredWhere(filters: CashFlowPaymentFilters, scope?: Scope): Prisma.CashFlowPaymentWhereInput {
  return {
    ...scopeWhere(scope), projectId: filters.projectId, counterpartyId: filters.counterpartyId,
    status: filters.status, type: filters.type,
    ...(filters.dateFrom || filters.dateTo ? { date: { gte: filters.dateFrom ? new Date(filters.dateFrom) : undefined, lte: filters.dateTo ? new Date(filters.dateTo) : undefined } } : {}),
    ...(filters.dueBefore ? { dueDate: { lte: new Date(filters.dueBefore) } } : {}),
  };
}
function snapshot(row: CashFlowPayment) {
  return { date: row.date.toISOString(), dueDate: row.dueDate?.toISOString() ?? null, amount: Number(row.amount).toFixed(2), type: row.type, projectId: row.projectId, counterpartyId: row.counterpartyId, invoiceId: row.invoiceId, description: row.description, status: row.status };
}
async function audit(tx: Tx, actorId: string | undefined, action: string, id: string, before: CashFlowPayment | null, after: CashFlowPayment | null) {
  await tx.auditLog.create({ data: { id: randomUUID(), userId: actorId, entityType: 'cashflow_payment', entityId: id, action, changes: { before: before ? snapshot(before) : null, after: after ? snapshot(after) : null } } });
}
async function lockInvoice(tx: Tx, id: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Invoice" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw new ValidationError('Счёт не найден.');
  const invoice = await tx.invoice.findUnique({ where: { id }, include: { Project: { select: { deletedAt: true } } } });
  if (!invoice || invoice.Project.deletedAt || invoice.paidAt || invoice.status === 'cancelled') throw new ConflictError('Счёт недоступен для планирования.');
  return invoice;
}
async function remaining(tx: Tx, invoice: {id: string; totalAmount: unknown}) {
  const { _sum } = await tx.transaction.aggregate({ where: { invoiceId: invoice.id, type: 'expense', status: 'confirmed', deletedAt: null }, _sum: { amount: true } });
  return Math.round(Number(invoice.totalAmount)*100) - Math.round(Number(_sum.amount ?? 0)*100);
}
async function validateLinks(tx: Tx, data: PaymentPlanInput) {
  if (data.projectId) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Project" WHERE "id" = ${data.projectId} AND "deletedAt" IS NULL FOR SHARE`;
    if (!rows.length) throw new ValidationError('Проект не найден или архивирован.');
  }
  if (data.counterpartyId) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT "id" FROM "Counterparty" WHERE "id" = ${data.counterpartyId} AND "deletedAt" IS NULL FOR SHARE`;
    if (!rows.length) throw new ValidationError('Контрагент не найден или архивирован.');
  }
  if (!validBudgetAmount(data.amount) || data.amount <= 0 || !paymentTypes.includes(data.type) ||
      !(data.date instanceof Date) || !Number.isFinite(data.date.getTime()) ||
      (data.dueDate && (!(data.dueDate instanceof Date) || !Number.isFinite(data.dueDate.getTime())))) throw new ValidationError('Некорректные данные платежа.');
}
async function lockedPayment(tx: Tx, id: string) {
  const preliminary = await tx.cashFlowPayment.findUnique({ where: { id } });
  if (!preliminary) throw new NotFoundError('Плановый платёж не найден.');
  // Invoice is always locked before its calendar entry, including actual payments.
  if (preliminary.invoiceId) {
    const locked = await tx.$queryRaw<Array<{id:string}>>`SELECT "id" FROM "Invoice" WHERE "id" = ${preliminary.invoiceId} FOR UPDATE`;
    if (!locked.length) throw new ConflictError('Связанный счёт не найден.');
  }
  const rows = await tx.$queryRaw<Array<{id:string}>>`SELECT "id" FROM "CashFlowPayment" WHERE "id" = ${id} FOR UPDATE`;
  if (!rows.length) throw new NotFoundError('Плановый платёж не найден.');
  const current = await tx.cashFlowPayment.findUnique({ where: { id } });
  if (!current || current.invoiceId !== preliminary.invoiceId) throw new ConflictError('Связь платежа изменилась.');
  return current;
}
export class CashFlowPaymentRepository {
  async findById(id: string, scope?: Scope): Promise<CashFlowPayment | null> {
    return prisma.cashFlowPayment.findFirst({ where: { id, ...scopeWhere(scope) }, include: relations });
  }
  async findWithFilters(filters: CashFlowPaymentFilters, skip?: number, take?: number, scope?: Scope): Promise<CashFlowPayment[]> {
    const args: Prisma.CashFlowPaymentFindManyArgs = { where: filteredWhere(filters,scope), include: relations, orderBy: [{date:'desc'},{createdAt:'desc'},{id:'desc'}], skip, take };
    return prisma.cashFlowPayment.findMany(args);
  }
  async countWithFilters(filters: CashFlowPaymentFilters, scope?: Scope): Promise<number> {
    return prisma.cashFlowPayment.count({ where: filteredWhere(filters,scope) });
  }
  async findDuePayments(): Promise<CashFlowPayment[]> {
    return prisma.cashFlowPayment.findMany({ where: { ...scopeWhere(), status: {in:['planned','scheduled']}, dueDate:{not:null} }, include:relations, orderBy:{dueDate:'asc'} });
  }
  async create(data: CashFlowPaymentCreateInput, actorId: string): Promise<CashFlowPayment> {
    if (data.status !== undefined && !['planned','scheduled'].includes(data.status)) throw new ConflictError('Создавать можно только плановые платежи.');
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx;
      await lockFinancePosting(tx, actorId, 'plan')
      if (data.invoiceId) {
        const invoice = await lockInvoice(tx,data.invoiceId);
        if (data.type !== 'expense' || (data.projectId != null && data.projectId !== invoice.projectId) ||
            (data.counterpartyId != null && data.counterpartyId !== invoice.supplierId)) throw new ConflictError('Платёж не соответствует счёту.');
        data = {...data, projectId:invoice.projectId, counterpartyId:invoice.supplierId};
        if (Math.round(data.amount*100) !== await remaining(tx,invoice)) throw new ConflictError('Плановая сумма должна равняться неоплаченному остатку счёта.');
        if (await tx.cashFlowPayment.findFirst({where:{invoiceId:invoice.id,status:{in:['planned','scheduled']}},select:{id:true}})) throw new ConflictError('Плановый платёж по счёту уже существует.');
      }
      await validateLinks(tx,data);
      const created = await tx.cashFlowPayment.create({data:{...data,id:randomUUID(),status:data.status ?? 'planned',updatedAt:new Date()}});
      await audit(tx,actorId,'create',created.id,null,created);
      return created;
    });
  }
  async update(id: string, data: CashFlowPaymentUpdateInput, actorId: string): Promise<CashFlowPayment> {
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx;
      await lockFinancePosting(tx, actorId, 'plan')
      const old = await lockedPayment(tx,id);
      assertPlanTransition(old.status,data.status);
      for (const key of ['projectId','invoiceId','counterpartyId','type'] as const) {
        if (data[key] !== undefined && data[key] !== old[key]) throw new ConflictError('Нельзя изменить привязку или тип платежа. Отмените план и создайте новый.');
      }
      if (old.invoiceId && data.amount !== undefined && Math.round(data.amount*100) !== Math.round(Number(old.amount)*100)) throw new ConflictError('Сумма связанного платежа определяется остатком счёта.');
      const target: PaymentPlanInput = { date:data.date ?? old.date, amount:data.amount ?? Number(old.amount), type:old.type as PaymentType, projectId:old.projectId, counterpartyId:old.counterpartyId, invoiceId:old.invoiceId, dueDate:data.dueDate === undefined ? old.dueDate : data.dueDate, description:data.description === undefined ? old.description : data.description };
      if (data.status !== 'cancelled') await validateLinks(tx,target);
      const updated = await tx.cashFlowPayment.update({where:{id},data:{ date:target.date, amount:target.amount, dueDate:target.dueDate, description:target.description,status:data.status ?? old.status,updatedAt:new Date()}});
      await audit(tx,actorId,'update',id,old,updated);
      return updated;
    });
  }
  async updateStatus(id: string, status: string, actorId: string): Promise<CashFlowPayment> {
    return this.update(id,{status:status as PaymentPlanInput['status']},actorId);
  }
  async delete(id: string, actorId: string): Promise<CashFlowPayment> {
    return prisma.$transaction(async extended => {
      const tx = extended as unknown as Tx;
      await lockFinancePosting(tx, actorId, 'delete-plan')
      const old = await lockedPayment(tx,id);
      if (old.invoiceId || old.status !== 'planned') throw new ConflictError('Удалять можно только несвязанный черновик. Используйте отмену платежа.');
      const deleted = await tx.cashFlowPayment.delete({where:{id}});
      await audit(tx,actorId,'delete',id,old,null);
      return deleted;
    });
  }
}
export const cashflowPayments = new CashFlowPaymentRepository();
export default cashflowPayments;
