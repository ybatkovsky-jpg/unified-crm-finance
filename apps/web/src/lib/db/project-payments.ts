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
import { qualifyDesignerBonusInTx } from './designer-bonus';
import { enqueueDesignerBonusReconcile, processPendingFinanceOutboxAfterCommit } from './finance-outbox';
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor';
import { canRecordFinance } from '@/lib/auth/permissions';
import { canViewAllProjects } from '@/lib/auth/roles';
import { FinanceForbiddenError } from './finance-liability';
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date';
import { executeTrustedReceipt } from './trusted-receipt-execution';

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
/** FIN-C.5.5.5B: net client-credit coverage of a payment stage = SUM(OFFSET) - SUM(RELEASE), in kopecks. */
export async function stageNetAppliedKopecks(tx:any, stageIds:string[]): Promise<Map<string,bigint>> {
  const ids=[...new Set(stageIds)]; const out=new Map<string,bigint>(ids.map(id=>[id,0n]));
  if(!ids.length)return out;
  // R02: one groupBy statement reads both OFFSET and RELEASE in a single PostgreSQL snapshot.
  const rows=await tx.financeCreditMovement.groupBy({by:['targetPaymentId','kind'],where:{targetPaymentId:{in:ids},targetType:'PAYMENT_STAGE',kind:{in:['OFFSET','RELEASE']}},_sum:{amountKopecks:true}});
  for(const r of rows as Array<{targetPaymentId:string|null;kind:string;_sum:{amountKopecks:bigint|null}}>){
    if(!r.targetPaymentId)continue;
    const amount=BigInt(r._sum.amountKopecks??0n);
    out.set(r.targetPaymentId,(out.get(r.targetPaymentId)??0n)+(r.kind==='RELEASE'?-amount:amount));
  }
  return out;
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

  /** Record client receipt and classify it explicitly as CLIENT_RECEIPT cash document. */
  async recordPayment(id:string,input:RecordPaymentInput,actorId:string,sessionToken?:string):Promise<ProjectPayment> {
    if(!validBudgetAmount(input.amount)||input.amount<=0)throw new ValidationError('Некорректная сумма платежа.');
    if(input.idempotencyKey!==undefined&&!/^[A-Za-z0-9_-]{16,128}$/.test(input.idempotencyKey))throw new ValidationError('Некорректный ключ запроса.');
    const now=new Date(),date=input.transactionDate?new Date(input.transactionDate):now;
    if(!Number.isFinite(date.getTime()))throw new ValidationError('Некорректная дата.');
    const amount=Math.round(input.amount*100),transactionId=randomUUID();
    const commandKey=input.idempotencyKey===undefined?`client-payment:${id}:${transactionId}`:`client-payment:${id}:${input.idempotencyKey}`;
    if (process.env.AUTH_TRUSTED_PUBLIC_KEY) {
      const stage = await prisma.projectPayment.findUnique({ where: { id }, select: { projectId: true } });
      if (!stage) throw new NotFoundError('Этап оплаты не найден.');
      const result = await executeTrustedReceipt<{stageId:string; replayed:boolean}>({
        endpoint: 'project-payment.record', projectId: stage.projectId, commandKey,
        details: { stageId: id, amountKopecks: String(amount), paymentMethod: input.paymentMethod ?? null,
          transactionDate: input.transactionDate ? date.toISOString() : null, description: input.description ?? null,
          idempotencyKeyProvided: input.idempotencyKey !== undefined },
      }, sessionToken);
      if (!result.replayed) await processPendingFinanceOutboxAfterCommit();
      return prisma.projectPayment.findUniqueOrThrow({ where: { id: result.stageId } });
    }
    const hashDate=input.transactionDate?date.toISOString():'SERVER_NOW';
    const requestHash=`client-receipt:${id}:${amount}:${input.paymentMethod??null}:${hashDate}:${input.description??''}`;
    let replay=false;
    // A long wait on U0/F3 can exhaust Prisma's transaction budget. Allow one
    // fresh transaction only while the first attempt was still read-only.
    let writeStarted=false;
    const attempt=()=>prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      const fresh=await lockFreshActorForUpdate(tx,actorId);
      if(!fresh||!canRecordFinance(fresh))throw new FinanceForbiddenError('Недостаточно финансовых полномочий.');
      await lockFinancialWriter(tx);
      const prior=await tx.financialCommand.findUnique({where:{idempotencyKey:commandKey}});
      if(prior){
        if(prior.commandType!=='CLIENT_RECEIPT'||prior.actorId!==fresh.id||prior.requestHash!==requestHash||prior.status!=='POSTED')throw new ConflictError('Идентификатор запроса уже использован с другими данными.');
        if(!canViewAllProjects(fresh.roleCodes)){const still=await tx.project.findFirst({where:{id:prior.projectId??'',managerId:fresh.id,deletedAt:null},select:{id:true}});if(!still)throw new FinanceForbiddenError('Проект вне области доступа.');}
        replay=true;
        return tx.projectPayment.findUniqueOrThrow({where:{id}});
      }
      if(input.idempotencyKey!==undefined){
        const legacy=await tx.transaction.findFirst({where:{source:'manual',externalId:commandKey},select:{id:true,projectId:true}});
        if(legacy){
          const owner=await tx.projectPayment.findUniqueOrThrow({where:{id}});
          if(owner.projectId!==legacy.projectId||owner.transactionId!==legacy.id)throw new ConflictError('Идентификатор запроса уже использован.');
          if(!canViewAllProjects(fresh.roleCodes)){const still=await tx.project.findFirst({where:{id:owner.projectId,managerId:fresh.id,deletedAt:null},select:{id:true}});if(!still)throw new FinanceForbiddenError('Проект вне области доступа.');}
          replay=true;
          return owner;
        }
      }
      const preview=await tx.projectPayment.findUnique({where:{id},select:{projectId:true}});
      if(!preview)throw new NotFoundError('Этап оплаты не найден.');
      writeStarted=true;
      await tx.financialCommand.create({data:{idempotencyKey:commandKey,commandType:'CLIENT_RECEIPT',actorId:fresh.id,scopeKind:'PROJECT',scopeId:preview.projectId,projectId:preview.projectId,requestHash}});
      const projectRows=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "Project" WHERE id=${preview.projectId} AND "deletedAt" IS NULL FOR UPDATE`;
      if(!projectRows.length)throw new NotFoundError('Проект не найден.');
      const stage=await lockProjectPayment(tx,id);
      if(!canViewAllProjects(fresh.roleCodes)&&stage.Project.managerId!==fresh.id)throw new FinanceForbiddenError('Проект вне области доступа.');
      const planned=Math.round(Number(stage.plannedAmount)*100),paid=Math.round(Number(stage.receivedAmount)*100);
      const netApplied=await stageNetAppliedKopecks(tx,[id]);
      const credited=Number(netApplied.get(id)??0n),remainder=planned-paid-credited;
      if(remainder<0)throw new ConflictError('Некорректное покрытие этапа.');
      if(amount<remainder&&!input.idempotencyKey)throw new ValidationError('Для частичной оплаты нужен уникальный ключ запроса.');
      const applied=remainder<=0?0:Math.min(amount,remainder),excess=amount-applied;
      if(excess>0&&!input.idempotencyKey)throw new ValidationError('Для поступления с переплатой нужен уникальный ключ запроса.');
      const category=await tx.category.findFirst({where:{type:'income',isActive:true},orderBy:[{order:'asc'},{id:'asc'}],select:{id:true}});
      if(!category)throw new ConflictError('Нет активной доходной категории.');
      const transaction=await tx.transaction.create({data:{
        id:transactionId,projectId:stage.projectId,categoryId:category.id,createdBy:fresh.id,date,amount:input.amount,type:'income',status:'confirmed',
        description:input.description??projectPaymentDescription(stage.paymentType),source:'client_receipt',externalId:commandKey,
        paymentMethod:input.paymentMethod??null,paymentType:stage.paymentType,updatedAt:now,
      }});
      const period=vladivostokBusinessPeriod(date);
      const cashDocumentId=randomUUID(),creditId=excess>0?randomUUID():null;
      await tx.financeCashDocument.create({data:{id:cashDocumentId,transactionId:transaction.id,kind:'CLIENT_RECEIPT',projectId:stage.projectId,counterpartyId:null,amountKopecks:BigInt(amount),currency:'RUB',businessDate:period.businessDate,periodKey:period.periodKey,commandKey,createdBy:fresh.id}});
      if(creditId)await tx.financeCredit.create({data:{id:creditId,kind:'CLIENT_OVERPAYMENT',projectId:stage.projectId,counterpartyId:null,originalKopecks:BigInt(excess),remainingKopecks:BigInt(excess),status:'OPEN',sourceCashDocumentId:cashDocumentId,commandKey,createdBy:fresh.id,updatedAt:now}});
      const updated=applied===0?stage:await tx.projectPayment.update({where:{id},data:{
        receivedAmount:(paid+applied)/100,transactionId:transaction.id,paymentMethod:input.paymentMethod??stage.paymentMethod,
        status:remainder-applied<=0?'paid':'partial',receivedAt:remainder-applied<=0?date:null,updatedAt:now,
      }});
      await tx.auditLog.create({data:{id:randomUUID(),userId:fresh.id,entityType:'project_payment',entityId:id,action:'record',
        changes:{before:{receivedAmount:paid/100,status:stage.status},after:{receivedAmount:(paid+applied)/100,status:updated.status}},
        metadata:{transactionId:transaction.id,cashDocumentId,creditId,amount:input.amount,appliedKopecks:applied,creditKopecks:excess,offsetKopecks:credited}}});
      await tx.financialCommand.update({where:{idempotencyKey:commandKey},data:{status:'POSTED',completedAt:now,resultKind:'CLIENT_RECEIPT',resultId:transaction.id,resultJson:{transactionId:transaction.id,cashDocumentId,creditId,stageId:id,appliedKopecks:applied,creditKopecks:excess}}});
      await qualifyDesignerBonusInTx(tx,stage.projectId,fresh.id,now);
      await enqueueDesignerBonusReconcile(tx,{projectId:stage.projectId,actorId:fresh.id,eventKey:`project-payment:${transaction.id}`,qualifiedAt:now});
      return updated;
    });
    const updated=await attempt().catch((error: unknown)=>{
      if(writeStarted || replay || input.idempotencyKey===undefined ||
        !(error instanceof Error) || !('code' in error) || error.code!=='P2028' ||
        !/expired|timeout/i.test(error.message))throw error;
      return attempt();
    });
    if(!replay)await processPendingFinanceOutboxAfterCommit();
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
    },
    actorId?: string
  ): Promise<ProjectPayment> {
    validateProjectPaymentPlan(data,true);
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
    // REL-03-FINAL-HARDENING (SEC102): fresh U0/U1 re-check when called from an API route.
    if (actorId !== undefined) {
      const fresh = await lockFreshActorForUpdate(tx, actorId);
      if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.');
    }
    await lockFinancialWriter(tx)
    const stage=await lockProjectPayment(tx,id);
    // D05: history exists by the presence of any credit movement (OFFSET or RELEASE), any direct refund allocation,
    // received money or the original receipt link — never only by currently positive net applied.
    const hasMovements=(await tx.financeCreditMovement.count({where:{targetPaymentId:id}}))>0;
    const hasDirectRefunds=(await tx.projectPaymentRefund.count({where:{targetPaymentId:id}}))>0;
    if((Number(stage.receivedAmount)>0||stage.transactionId!==null||hasMovements||hasDirectRefunds) &&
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
  async getCoverage(projectId: string, dbOverride?: Prisma.TransactionClient): Promise<PaymentCoverage> {
    // R02: stages and both movement kinds must come from one consistent snapshot.
    const calculate = async (tx: any): Promise<PaymentCoverage> => {
      const stages: any[] = await tx.projectPayment.findMany({ where: { projectId } });
      const netApplied = await stageNetAppliedKopecks(tx, stages.map(s => s.id));
      const covered = (p: typeof stages[number]) => Math.round((Math.round(Number(p.receivedAmount) * 100) + Number(netApplied.get(p.id) ?? 0n))) / 100;
      const total = Math.round(stages.reduce((s, p) => s + Math.round(Number(p.plannedAmount) * 100), 0)) / 100;
      const received = Math.round(stages.reduce((s, p) => s + Math.round(covered(p) * 100), 0)) / 100;
      const prepayment = stages.find((p) => p.paymentType === 'prepayment');
      const prepaymentCovered = prepayment ? covered(prepayment) : 0;
      const prepaymentPlanned = prepayment ? Number(prepayment.plannedAmount) : 0;
      return { total, received, percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0, prepaymentMet: prepaymentPlanned > 0 ? prepaymentCovered >= prepaymentPlanned - 0.01 : received > 0, fullyPaid: total > 0 ? received >= total - 0.01 : false };
    };
    if (dbOverride) return calculate(dbOverride);
    return prisma.$transaction(calculate, { isolationLevel: 'RepeatableRead', timeout: 15000 });
  }

  async delete(id: string, sessionToken?: string, actorId?: string): Promise<void> {
    if (process.env.AUTH_TRUSTED_PUBLIC_KEY) {
      const stage = await prisma.projectPayment.findUnique({ where: { id }, select: { projectId: true } });
      if (!stage) throw new NotFoundError('Этап оплаты не найден.');
      if (actorId !== undefined) {
        const allowed = await prisma.$transaction(async tx => {
          const fresh = await lockFreshActorForUpdate(tx as unknown as Prisma.TransactionClient, actorId);
          return !!fresh && canRecordFinance(fresh);
        });
        if (!allowed) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.');
      }
      await executeTrustedReceipt<{ id: string }>({
        endpoint: 'project-payment.delete', projectId: stage.projectId,
        commandKey: `project-payment-delete:${id}:${randomUUID()}`, details: { stageId: id },
      }, sessionToken);
      return;
    }
    await prisma.$transaction(async extended => {
      const tx = extended as any;
      if (actorId !== undefined) {
        const fresh = await lockFreshActorForUpdate(tx, actorId);
        if (!fresh || !canRecordFinance(fresh)) throw new FinanceForbiddenError('Недостаточно финансовых полномочий.');
      }
      await lockFinancialWriter(tx);
      const stage = await lockProjectPayment(tx, id);
      const hasMovements = (await tx.financeCreditMovement.count({ where: { targetPaymentId: id } })) > 0;
      const hasDirectRefunds = (await tx.projectPaymentRefund.count({ where: { targetPaymentId: id } })) > 0;
      if (hasMovements || hasDirectRefunds) throw new ConflictError('Нельзя удалить этап, по которому есть зачёт, возврат или иная финансовая история.');
      if ((Number(stage.receivedAmount) > 0 || stage.transactionId !== null)) throw new ConflictError('Нельзя удалить этап, по которому зафиксирована оплата.');
      await tx.projectPayment.delete({ where: { id } });
    });
  }
}

export const projectPayments = new ProjectPaymentRepository();
export default projectPayments;
