import {lockFinancialWriter} from './financial-lock-order'
/**
 * ProjectPaymentRepository — этапы оплаты клиента по проекту (FIN-01).
 *
 * По умолчанию проект имеет 2 этапа: предоплата 70% + финальная оплата 30%.
 * При фиксации платежа создаётся связанная Transaction(type=income) и
 * обновляется receivedAmount/status этапа.
 */

import { prisma } from './prisma';
import type { ProjectPayment, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { projectPaymentDescription } from '@/lib/format';
import { NotFoundError, ValidationError, ConflictError } from './errors';
import { validBudgetAmount } from './budget-validation';
import { validPaymentDate } from './cashflow-validation';
import { reconcileDesignerBonusAfterCommit, tryEarnDesignerBonusInTx } from './designer-bonus';
import { enqueueDesignerBonusReconcile, processPendingFinanceOutboxAfterCommit } from './finance-outbox';

export type ProjectPaymentType = 'prepayment' | 'final' | 'other';
export type ProjectPaymentStatus = 'planned' | 'partial' | 'paid';
export type PaymentMethod = 'cash' | 'bank' | 'card';

function paymentStageOrder(paymentType: string): number {
  if (paymentType === 'prepayment') return 0;
  if (paymentType === 'final') return 2;
  return 1;
}

export type ProjectPaymentCreateInput = {
  paymentType: ProjectPaymentType;
  plannedPercent?: number;
  /** Фиксированная плановая сумма (вместо процента). Приоритетнее plannedPercent. */
  plannedAmount?: number;
  dueDate?: Date | string | null;
  notes?: string;
};

export type RecordPaymentInput = {
  amount: number;
  paymentMethod?: PaymentMethod;
  transactionDate?: Date | string;
  description?: string;
  idempotencyKey?: string;
};

export type PaymentCoverage = {
  total: number;
  received: number;
  percent: number;
  prepaymentMet: boolean;
  fullyPaid: boolean;
};

export function validateProjectPaymentPlan(data: unknown, partial = false): asserts data is ProjectPaymentCreateInput {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ValidationError('Некорректный план оплаты.');
  const d=data as Record<string,unknown>;
  if(Object.keys(d).some(k=>!['paymentType','plannedPercent','plannedAmount','dueDate','notes'].includes(k))) throw new ValidationError('Недопустимое поле плана.');
  if((!partial||d.paymentType!==undefined)&&!['prepayment','final','other'].includes(d.paymentType as string)) throw new ValidationError('Некорректный тип этапа.');
  if(d.plannedAmount!==undefined&&(!validBudgetAmount(d.plannedAmount)||d.plannedAmount<=0)) throw new ValidationError('Некорректная сумма этапа.');
  if(d.plannedPercent!==undefined&&(typeof d.plannedPercent!=='number'||!Number.isFinite(d.plannedPercent)||d.plannedPercent<=0||d.plannedPercent>1)) throw new ValidationError('Процент должен быть больше 0 и не больше 100%.');
  if(d.dueDate!==undefined&&d.dueDate!==null&&!(d.dueDate instanceof Date?Number.isFinite(d.dueDate.getTime()):validPaymentDate(d.dueDate))) throw new ValidationError('Некорректный срок.');
  if(d.notes!==undefined&&d.notes!==null&&(typeof d.notes!=='string'||d.notes.length>2000)) throw new ValidationError('Некорректное примечание.');
}
export async function lockProjectPayment(tx:Prisma.TransactionClient,id:string) {
  const rows=await tx.$queryRaw<Array<{id:string}>>`SELECT "id" FROM "ProjectPayment" WHERE "id"=${id} FOR UPDATE`;
  if(!rows.length)throw new NotFoundError('Этап оплаты не найден.');
  const stage=await tx.projectPayment.findUnique({where:{id},include:{Project:{select:{id:true,contactId:true,managerId:true,deletedAt:true,contractAmount:true}}}});
  if(!stage||stage.Project.deletedAt)throw new NotFoundError('Этап оплаты не найден.');
  return stage;
}

export class ProjectPaymentRepository {
  async findByProject(projectId: string): Promise<ProjectPayment[]> {
    const stages = await prisma.projectPayment.findMany({
      where: { projectId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      include: {
        Transaction: { select: { id: true, amount: true, date: true, paymentMethod: true } },
      },
    });
    return stages.sort((a, b) => paymentStageOrder(a.paymentType) - paymentStageOrder(b.paymentType));
  }

  async findById(id: string): Promise<ProjectPayment | null> {
    return prisma.projectPayment.findUnique({
      where: { id },
      include: {
        Transaction: { select: { id: true, amount: true, date: true, paymentMethod: true } },
      },
    });
  }

  /**
   * Создать этап оплаты. Плановая сумма считается из contractAmount*percent проекта,
   * либо задаётся явно через plannedAmount (фиксированная сумма).
   */
  async create(projectId: string, data: ProjectPaymentCreateInput): Promise<ProjectPayment> {
    validateProjectPaymentPlan(data);
    const project = await prisma.project.findUnique({
      where: { id: projectId, deletedAt:null },
      select: { contractAmount: true },
    });
    if (!project) throw new NotFoundError('Project not found');

    const contractAmount = Number(project.contractAmount ?? 0);

    // Фиксированная сумма имеет приоритет над процентом.
    let percent: number;
    let plannedAmount: number;
    if (data.plannedAmount != null && data.plannedAmount > 0) {
      plannedAmount = Math.round(data.plannedAmount * 100) / 100;
      percent = contractAmount > 0 ? plannedAmount / contractAmount : 0;
    } else {
      percent = data.plannedPercent ?? (data.paymentType === 'prepayment' ? 0.7 : 0.3);
      plannedAmount = Math.round(contractAmount * percent * 100) / 100;
    }

    return prisma.projectPayment.create({
      data: {
        id: randomUUID(),
        projectId,
        paymentType: data.paymentType,
        plannedPercent: percent,
        plannedAmount,
        status: 'planned',
        dueDate: data.dueDate ? new Date(data.dueDate) : null,
        notes: data.notes ?? null,
        updatedAt: new Date(),
      },
    });
  }

  /**
   * Idempotent: если этапов нет — создаёт prepayment 70% + final 30%.
   * Возвращает все этапы проекта.
   */
  async ensureDefaultStages(projectId: string): Promise<ProjectPayment[]> {
    const project = await prisma.project.findFirst({
      where: { id: projectId, deletedAt: null },
      select: { contractAmount: true, ProjectPayment: { take: 1, select: { id: true } } },
    });
    if (!project) throw new NotFoundError('Заказ не найден.');
    if (!project.ProjectPayment.length) {
      const contractKopecks = Math.round(Number(project.contractAmount ?? 0) * 100);
      const prepayment = Math.round(contractKopecks * 7 / 10);
      const updatedAt = new Date();
      await prisma.projectPayment.createMany({
        data: [
          { id: `${projectId}:prepayment`, projectId, paymentType: 'prepayment', plannedPercent: 0.7, plannedAmount: prepayment / 100, updatedAt },
          { id: `${projectId}:final`, projectId, paymentType: 'final', plannedPercent: 0.3, plannedAmount: (contractKopecks - prepayment) / 100, updatedAt },
        ],
        skipDuplicates: true,
      });
    }
    return this.findByProject(projectId);
  }

  /** Record an actual client receipt under the same stage lock as bank reconciliation. */
  async recordPayment(id:string,input:RecordPaymentInput,actorId:string):Promise<ProjectPayment> {
    if(!validBudgetAmount(input.amount)||input.amount<=0)throw new ValidationError('Некорректная сумма платежа.');
    if(input.idempotencyKey!==undefined&&!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey))throw new ValidationError('Некорректный ключ запроса.');
    const now=new Date(),date=input.transactionDate?new Date(input.transactionDate):now;
    if(!Number.isFinite(date.getTime()))throw new ValidationError('Некорректная дата.');
    const updated=await prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
    await lockFinancialWriter(tx)
      const stage=await lockProjectPayment(tx,id);
      const planned=Math.round(Number(stage.plannedAmount)*100),paid=Math.round(Number(stage.receivedAmount)*100),amount=Math.round(input.amount*100);
      const externalId=input.idempotencyKey===undefined?undefined:`client-payment:${id}:${input.idempotencyKey}`;
      if(externalId&&await tx.transaction.findFirst({where:{source:'manual',externalId},select:{id:true}}))throw new ConflictError('Этот запрос оплаты уже проведён.');
      const remainder=planned-paid;
      if(stage.status==='paid'||remainder<=0)throw new ConflictError('Этап уже оплачен.');
      if(amount>remainder)throw new ConflictError('Сумма превышает остаток этапа. Отдельно учтите переплату.');
      if(amount<remainder&&!externalId)throw new ValidationError('Для частичной оплаты нужен уникальный ключ запроса.');
      const category=await tx.category.findFirst({where:{type:'income',isActive:true},orderBy:[{order:'asc'},{id:'asc'}],select:{id:true}});
      if(!category)throw new ConflictError('Нет активной доходной категории.');
      const transaction=await tx.transaction.create({data:{
        id:randomUUID(),projectId:stage.projectId,categoryId:category.id,createdBy:actorId,date,amount:input.amount,type:'income',status:'confirmed',
        description:input.description??projectPaymentDescription(stage.paymentType),source:'manual',externalId,
        paymentMethod:input.paymentMethod??null,paymentType:stage.paymentType,updatedAt:now,
      }});
      const updated=await tx.projectPayment.update({where:{id},data:{
        receivedAmount:(paid+amount)/100,transactionId:transaction.id,paymentMethod:input.paymentMethod??stage.paymentMethod,
        status:amount===remainder?'paid':'partial',receivedAt:amount===remainder?date:null,updatedAt:now,
      }});
      await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'project_payment',entityId:id,action:'record',
        changes:{before:{receivedAmount:paid/100,status:stage.status},after:{receivedAmount:(paid+amount)/100,status:updated.status}},
        metadata:{transactionId:transaction.id,amount:input.amount}}});
      await tryEarnDesignerBonusInTx(tx,stage.projectId,actorId);
      await enqueueDesignerBonusReconcile(tx,{projectId:stage.projectId,actorId,eventKey:`project-payment:${transaction.id}`,qualifiedAt:now});
      return updated;
    });
    await reconcileDesignerBonusAfterCommit(updated.projectId,actorId);
    await processPendingFinanceOutboxAfterCommit();
    return updated;
  }

  /**
   * Обновить план этапа (тип, % или фиксированную сумму, примечание, срок).
   * plannedAmount приоритетнее plannedPercent.
   */
  async update(
    id: string,
    data: {
      paymentType?: ProjectPaymentType;
      plannedPercent?: number;
      plannedAmount?: number;
      dueDate?: Date | string | null;
      notes?: string | null;
    }
  ): Promise<ProjectPayment> {
    validateProjectPaymentPlan(data,true);
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
    await lockFinancialWriter(tx)
    const stage=await lockProjectPayment(tx,id);
    if((Number(stage.receivedAmount)>0||stage.transactionId!==null) &&
        (data.paymentType!==undefined||data.plannedPercent!==undefined||data.plannedAmount!==undefined))throw new ConflictError('Нельзя менять финансовые условия этапа после поступления оплаты.');
    const contractAmount = Number(stage.Project.contractAmount ?? 0);
    const updateData: Record<string, unknown> = { updatedAt: new Date() };

    if (data.paymentType !== undefined) updateData.paymentType = data.paymentType;
    if (data.notes !== undefined) updateData.notes = data.notes;
    if (data.dueDate !== undefined) updateData.dueDate = data.dueDate ? new Date(data.dueDate) : null;

    if (data.plannedAmount != null && data.plannedAmount > 0) {
      const amt = Math.round(data.plannedAmount * 100) / 100;
      updateData.plannedAmount = amt;
      updateData.plannedPercent = contractAmount > 0 ? amt / contractAmount : 0;
    } else if (data.plannedPercent != null) {
      updateData.plannedPercent = data.plannedPercent;
      updateData.plannedAmount = Math.round(contractAmount * data.plannedPercent * 100) / 100;
    }

    return tx.projectPayment.update({ where: { id }, data: updateData });
    });
  }

  /**
   * Покрытие проекта оплатами: общая сумма плана/факта, % выполнения,
   * флаги предоплата-покрыта (70%) и полностью оплачено.
   */
  async getCoverage(projectId: string): Promise<PaymentCoverage> {
    const stages = await prisma.projectPayment.findMany({ where: { projectId } });
    const total = stages.reduce((s, p) => s + Number(p.plannedAmount), 0);
    const received = stages.reduce((s, p) => s + Number(p.receivedAmount), 0);
    const prepayment = stages.find((p) => p.paymentType === 'prepayment');
    const prepaymentReceived = prepayment ? Number(prepayment.receivedAmount) : 0;
    const prepaymentPlanned = prepayment ? Number(prepayment.plannedAmount) : 0;

    return {
      total,
      received,
      percent: total > 0 ? Math.round((received / total) * 100) : 0,
      prepaymentMet: prepaymentPlanned > 0 ? prepaymentReceived >= prepaymentPlanned - 0.01 : received > 0,
      fullyPaid: total > 0 ? received >= total - 0.01 : false,
    };
  }

  async delete(id: string): Promise<void> {
    const { count } = await prisma.projectPayment.deleteMany({ where: { id, receivedAmount: 0, transactionId: null } });
    if (!count) throw new ConflictError('Нельзя удалить этап, по которому зафиксирована оплата.');
  }
}

export const projectPayments = new ProjectPaymentRepository();
export default projectPayments;
