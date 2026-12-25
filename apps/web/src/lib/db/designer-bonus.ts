import {lockFinancialWriter} from './financial-lock-order'
/**
 * DesignerBonusRepository — бонус дизайнеру по проекту (минимальный след для PROJ-13).
 *
 * Полная логика выплат и накопленного долга дизайнера по нескольким проектам
 * относится к FIN-06 (Phase 8). Здесь — ровно то, что нужно для проверки
 * условия закрытия: сумма, статус (pending|paid), отметка о выплате.
 *
 * Дефолтный процент — 10% от суммы договора (см. PRODUCT-SPEC / CRM-фаза).
 */

import { prisma } from './prisma';
import type { DesignerBonus, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { NotFoundError, ConflictError,ValidationError } from './errors';
import { parseBonus } from './designer-bonus-validation';
import { validBudgetAmount } from './budget-validation';
import { fromKopecks, sumKopecks, toKopecks } from '@/lib/finance/money';
import { nonNegativeKopecks } from '@/lib/finance/debt-balance';
import { hasFullAcceptanceCoverage } from './acceptance-coverage';
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date';
import { settlePerformerLiabilityInTx, FinanceForbiddenError } from './finance-liability';
import { lockFreshActorForUpdate } from '@/lib/auth/fresh-actor';
import { canRecordFinance } from '@/lib/auth/permissions';
import { canViewAllProjects } from '@/lib/auth/roles';
type Tx=Prisma.TransactionClient;
const snapshot=(b:DesignerBonus)=>({designerId:b.designerId,percent:b.percent,amount:Number(b.amount).toFixed(2),status:b.status,paidAt:b.paidAt?.toISOString()??null,notes:b.notes});
async function lockProject(tx:Tx,id:string){const rows=await tx.$queryRaw<Array<{id:string}>>`SELECT id FROM "Project" WHERE id=${id} AND "deletedAt" IS NULL FOR UPDATE`;if(!rows.length)throw new NotFoundError('Проект не найден.');return tx.project.findUniqueOrThrow({where:{id},select:{managerId:true,contractAmount:true}});}
async function audit(tx:Tx,actorId:string|undefined,action:string,before:DesignerBonus|null,after:DesignerBonus,metadata?:Prisma.InputJsonValue){await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'designer_bonus',entityId:after.id,action,changes:{before:before?snapshot(before):null,after:snapshot(after)},metadata}});}

/** QUAL-01/02: once-only immutable evidence; freezes amount/recipient/date and proof IDs. */
/** FIN-C.5.5.5B: qualification uses net confirmed client payment = confirmed income - CLIENT_REFUND documents.
 * Already earned qualifications are immutable and are not automatically reversed by a later refund. */
async function netConfirmedClientPaymentKopecks(tx:Tx,projectId:string):Promise<bigint>{
  const {_sum}=await tx.transaction.aggregate({where:{projectId,type:'income',status:'confirmed',deletedAt:null},_sum:{amount:true}});
  const refunds=await tx.financeCashDocument.aggregate({where:{projectId,kind:'CLIENT_REFUND'},_sum:{amountKopecks:true}});
  return toKopecks(_sum.amount??0)-BigInt(refunds._sum.amountKopecks??0n);
}

async function findOrCreateDesignerBonusQualification(tx:Tx,bonus:DesignerBonus,actorId:string,at:Date){
  const existing=await tx.designerBonusQualification.findUnique({where:{bonusId:bonus.id}});
  if(existing)return existing;
  if(bonus.status!=='pending'||!bonus.designerId)return null;
  const amountKopecks=bonusKopecksForCost(bonus.amount);
  if(amountKopecks<=0n)return null;
  if(!await hasFullAcceptanceCoverage(tx,bonus.projectId))return null;
  const project=await tx.project.findUnique({where:{id:bonus.projectId},select:{contractAmount:true}});
  if(!project)return null;
  const contractKopecks=toKopecks(project.contractAmount??0), confirmedPaymentKopecks=await netConfirmedClientPaymentKopecks(tx,bonus.projectId);
  if(contractKopecks<=0n||confirmedPaymentKopecks<contractKopecks)return null;
  const [acts,revenues,incomes]=await Promise.all([
    tx.acceptanceAct.findMany({where:{projectId:bonus.projectId,status:'signed'},select:{id:true},orderBy:{id:'asc'}}),
    tx.revenueRecognition.findMany({where:{projectId:bonus.projectId,entryType:'ORIGINAL'},select:{id:true},orderBy:{id:'asc'}}),
    tx.transaction.findMany({where:{projectId:bonus.projectId,type:'income',status:'confirmed',deletedAt:null},select:{id:true},orderBy:{id:'asc'}}),
  ]);
  const period=vladivostokBusinessPeriod(at);
  return tx.designerBonusQualification.upsert({
    where:{bonusId:bonus.id},
    update:{},
    create:{
      id:randomUUID(),bonusId:bonus.id,projectId:bonus.projectId,qualifiedAt:at,
      businessDate:period.businessDate,periodKey:period.periodKey,amountKopecks,
      performerId:bonus.designerId,contractKopecks,confirmedPaymentKopecks,
      proof:{signedAcceptanceActIds:acts.map(a=>a.id),originalRevenueRecognitionIds:revenues.map(r=>r.id),confirmedIncomeTransactionIds:incomes.map(t=>t.id)},
      actorId,
    },
  });
}

/** Accrue the earned bonus as expense + OPEN performer liability. No payout happens here. */
async function ensureDesignerBonusEarned(tx:Tx,bonus:DesignerBonus,actorId:string){
  if(!actorId)throw new ValidationError('Укажите исполнителя для проведения бонуса.');
  const sourceId=`designer-bonus:${bonus.id}`;
  const existingCost=await tx.costEvent.findFirst({where:{sourceType:'DESIGNER_BONUS_EARNED',sourceId,sourceRevision:1,entryType:'ORIGINAL'},select:{id:true,amountKopecks:true}});
  if(existingCost){
    const current=await tx.designerBonusQualification.findUnique({where:{bonusId:bonus.id},select:{amountKopecks:true}});
    if(current&&existingCost.amountKopecks!==current.amountKopecks)throw new ConflictError('Бонус уже проведён в другой сумме.');
    const liability=await tx.performerLiability.findUnique({where:{costEventId:existingCost.id},select:{id:true}});
    if(!liability)throw new ConflictError('У заработанного бонуса отсутствует обязательство исполнителя.');
    return {liabilityId:liability.id,replayed:true};
  }
  const qualification=await findOrCreateDesignerBonusQualification(tx,bonus,actorId,new Date());
  if(!qualification)throw new ConflictError('Условия возникновения права на бонус исполнителя не выполнены.');
  const bonusKopecks=qualification.amountKopecks;
  // EARN-03: a bonus is a project-level expense. Only attribute it when the project has one
  // unambiguous allocation; multi-act profit distortion needs an approved allocation methodology.
  const allocationCandidates=await tx.acceptanceAllocation.findMany({where:{acceptanceAct:{projectId:bonus.projectId}},select:{id:true},take:2});
  const allocation=allocationCandidates.length===1?allocationCandidates[0]:null;
  // PERIOD-01: posted date is the stored qualification date, never the worker processing time.
  const now=qualification.qualifiedAt;
  const period={businessDate:qualification.businessDate,periodKey:qualification.periodKey};
  const commandKey=`designer-bonus-earned:${bonus.id}`;
  await tx.financialCommand.create({data:{idempotencyKey:commandKey,commandType:'DESIGNER_BONUS_EARNED',actorId,scopeKind:'PROJECT',scopeId:bonus.projectId,projectId:bonus.projectId,requestHash:`designer-bonus:${bonus.id}:${bonusKopecks.toString()}`}});
  const event=await tx.costEvent.create({data:{id:randomUUID(),projectId:bonus.projectId,allocationId:allocation?.id??null,costClass:'DESIGNER_BONUS',sourceType:'DESIGNER_BONUS_EARNED',sourceId,sourceRevision:1,amountKopecks:bonusKopecks,entryType:'ORIGINAL',occurredAt:now,businessDate:period.businessDate,periodKey:period.periodKey,commandKey,entryKey:`${commandKey}:event`}});
  const recognition=await tx.costRecognition.create({data:{id:randomUUID(),costEventId:event.id,projectId:bonus.projectId,allocationId:allocation?.id??null,costClass:'DESIGNER_BONUS',location:'COGS',amountKopecks:bonusKopecks,entryType:'ORIGINAL',businessDate:period.businessDate,periodKey:period.periodKey,commandKey,entryKey:`${commandKey}:recognition`}});
  const liability=await tx.performerLiability.create({data:{id:randomUUID(),costEventId:event.id,performerId:qualification.performerId,amountKopecks:bonusKopecks,outstandingKopecks:bonusKopecks,status:'OPEN'}});
  const accrueLedgerId=randomUUID();
  await tx.performerLiabilityLedger.create({data:{id:accrueLedgerId,liabilityId:liability.id,costEventId:event.id,kind:'ACCRUE',amountKopecks:bonusKopecks,payoutEventId:null,sequence:0,commandKey,businessDate:period.businessDate,periodKey:period.periodKey,idempotencyKey:`${commandKey}:liability:accrue`}});
  await tx.financialCommand.update({where:{idempotencyKey:commandKey},data:{status:'POSTED',completedAt:now,resultKind:'COST_RECOGNITION',resultId:recognition.id,resultJson:{costEventId:event.id,costRecognitionIds:[recognition.id],liabilityId:liability.id,ledgerIds:[accrueLedgerId],location:'COGS'}}});
  return {liabilityId:liability.id,replayed:false};
}

/**
 * Idempotent automatic earn attempt inside an existing financial transaction.
 * Caller already holds the financial shared lock and project scope lock.
 * Returns null while either condition (signed coverage / full client payment) is not met.
 */
export async function tryEarnDesignerBonusInTx(tx:Tx,projectId:string,actorId:string){
  const bonus=await tx.designerBonus.findUnique({where:{projectId}});
  if(!bonus||bonus.status!=='pending'||!bonus.designerId||Number(bonus.amount)<=0)return null;
  const already=await tx.costEvent.findFirst({where:{sourceType:'DESIGNER_BONUS_EARNED',sourceId:`designer-bonus:${bonus.id}`,sourceRevision:1,entryType:'ORIGINAL'},select:{id:true}});
  if(already)return null;
  const qualification=await findOrCreateDesignerBonusQualification(tx,bonus,actorId,new Date());
  if(!qualification)return null;
  const earned=await ensureDesignerBonusEarned(tx,bonus,actorId);
  if(!earned.replayed)await audit(tx,actorId,'earn_auto',bonus,bonus,{liabilityId:earned.liabilityId});
  return earned;
}

/** Record immutable qualification only (no expense/liability). Accrual is performed by the single Outbox path. */
export async function qualifyDesignerBonusInTx(tx:Tx,projectId:string,actorId:string,at=new Date()){
  const bonus=await tx.designerBonus.findUnique({where:{projectId}});
  if(!bonus||bonus.status!=='pending')return null;
  return findOrCreateDesignerBonusQualification(tx,bonus,actorId,at);
}

export type DesignerBonusStatus = 'pending' | 'paid';

export type DesignerBonusUpsertInput = {
  designerId?: string | null;
  percent?: number;
  amount?: number;
  notes?: string | null;
};

export class DesignerBonusRepository {
  /**
   * Найти бонус проекта (1:1). Возвращает null, если бонуса нет.
   */
  async findByProject(projectId: string): Promise<DesignerBonus | null> {
    return prisma.designerBonus.findUnique({
      where: { projectId },
      include: {
        Designer: { select: { id: true, name: true, email: true } },
      },
    });
  }

  async findById(id: string): Promise<DesignerBonus | null> {
    return prisma.designerBonus.findUnique({
      where: { id },
      include: {
        Designer: { select: { id: true, name: true, email: true } },
      },
    });
  }

  /**
   * Создать или обновить бонус проекта.
   * При создании без явного amount и designerId — сумма считается как
   * percent * contractAmount, дизайнер берётся из managerId проекта.
   */
  async upsert(projectId:string,input:DesignerBonusUpsertInput,actorId?:string):Promise<DesignerBonus>{
    const data=parseBonus(input);
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
    await lockFinancialWriter(tx)
      const project=await lockProject(tx,projectId);
      const old=await tx.designerBonus.findUnique({where:{projectId}});
      if(old?.status==='paid')throw new ConflictError('Выплаченный бонус нельзя изменить.');
      const alreadyEarned=old?await tx.costEvent.findFirst({where:{sourceType:'DESIGNER_BONUS_EARNED',sourceId:`designer-bonus:${old.id}`,entryType:'ORIGINAL'},select:{id:true}}):null;
      const qualified=old?await tx.designerBonusQualification.findUnique({where:{bonusId:old.id},select:{id:true}}):null;
      const percent=data.percent??old?.percent??0.1;
      const amount=data.amount??(data.percent!==undefined||!old?Math.round(Number(project.contractAmount??0)*percent*100)/100:Number(old.amount));
      if(!validBudgetAmount(amount))throw new ValidationError('Некорректная сумма бонуса.');
      const designerId=data.designerId===undefined?(old?old.designerId:project.managerId):data.designerId;
      if((alreadyEarned||qualified)&&(amount!==Number(old?.amount)||designerId!==old?.designerId))throw new ConflictError('Заработанный бонус нельзя изменить по сумме или получателю без корректирующей операции.');
      if(designerId&&!await tx.user.findFirst({where:{id:designerId,isActive:true,deletedAt:null},select:{id:true}}))throw new ValidationError('Получатель бонуса не найден или неактивен.');
      const updated=old?await tx.designerBonus.update({where:{id:old.id},data:{designerId,percent,amount,notes:data.notes===undefined?old.notes:data.notes,updatedAt:new Date()}}):
        await tx.designerBonus.create({data:{id:randomUUID(),projectId,designerId,percent,amount,notes:data.notes??null,status:'pending',updatedAt:new Date()}});
      // P0-04: configuring a bonus after coverage+payment already exist must also raise the right.
      if(actorId&&updated.status==='pending'){
        const at=new Date()
        const qualification=await qualifyDesignerBonusInTx(tx,projectId,actorId,at)
        if(qualification)await tx.financeOutbox.create({data:{id:randomUUID(),topic:'DESIGNER_BONUS_RECONCILE',dedupeKey:`designer-bonus-reconcile:bonus-configured:${randomUUID()}`,payload:{projectId,actorId,qualifiedAt:qualification.qualifiedAt.toISOString()}}})
      }
      await audit(tx,actorId,old?'update':'create',old,updated);
      return updated;
    });
  }

  /** Fix earned bonus right: expense + OPEN performer liability, before any payout. */
  async earn(id:string,actorId:string):Promise<DesignerBonus>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      await lockFinancialWriter(tx);
      const initial=await tx.designerBonus.findUnique({where:{id},select:{projectId:true}});
      if(!initial)throw new NotFoundError('Бонус не найден.');
      const project=await lockProject(tx,initial.projectId);
      const bonus=await tx.designerBonus.findUnique({where:{id}});
      if(!bonus)throw new NotFoundError('Бонус не найден.');
      if(bonus.status==='paid')throw new ConflictError('Бонус уже выплачен; повторное начисление не требуется.');
      if(bonus.status!=='pending')throw new ConflictError('Некорректный статус бонуса.');
      const qualification=await tx.designerBonusQualification.findUnique({where:{bonusId:bonus.id},select:{id:true}});
      if(!qualification){
        if(!await hasFullAcceptanceCoverage(tx,bonus.projectId))throw new ConflictError('Начисление бонуса заблокировано: полное исполнение договора не подтверждено.');
        if(Number(bonus.amount)>0&&!bonus.designerId)throw new ConflictError('Укажите получателя бонуса.');
        const received=await netConfirmedClientPaymentKopecks(tx,bonus.projectId),contract=toKopecks(project.contractAmount??0);
        if(contract<=0n||received<contract)throw new ConflictError('Бонус заработан только после полной подтверждённой оплаты договора.');
      }
      const earned=await ensureDesignerBonusEarned(tx,bonus,actorId);
      if(!earned.replayed)await audit(tx,actorId,'earn',bonus,bonus,{liabilityId:earned.liabilityId});
      return bonus;
    });
  }

  /** Record an actual bonus payout declaration; no bank transfer is performed. */
  async markPaid(id:string,overrideUnmet=false,actorId?:string,reason?:string):Promise<DesignerBonus>{
    if(overrideUnmet&&!reason?.trim())throw new ValidationError('Укажите причину досрочной выплаты.');
    if(!actorId)throw new ValidationError('Укажите исполнителя для проведения бонуса.');
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      // U0 user-admin advisory → U1 fresh actor row; replay is never authorized from stale session roles.
      const freshActor=await lockFreshActorForUpdate(tx,actorId);
      if(!freshActor||!canRecordFinance(freshActor))throw new FinanceForbiddenError('Недостаточно актуальных финансовых полномочий для выплаты исполнителю.');
    await lockFinancialWriter(tx)
      const initial=await tx.designerBonus.findUnique({where:{id},select:{projectId:true}});
      if(!initial)throw new NotFoundError('Бонус не найден.');
      // Preview only: no Project row lock before the settlement C4 claim. Settlement
      // itself locks Project after claiming its FinancialCommand. Object access is
      // still checked from fresh DB roles before any early return for an already paid bonus.
      const project=await tx.project.findUnique({where:{id:initial.projectId},select:{managerId:true,contractAmount:true,deletedAt:true}});
      if(!project||project.deletedAt)throw new NotFoundError('Бонус не найден.');
      if(!canViewAllProjects(freshActor.roleCodes)&&project.managerId!==freshActor.id)throw new FinanceForbiddenError('Нет доступа к бонусу проекта.');
      const bonus=await tx.designerBonus.findUnique({where:{id}});
      if(!bonus)throw new NotFoundError('Бонус не найден.');
      if(bonus.status==='paid')return bonus;
      if(bonus.status!=='pending')throw new ConflictError('Некорректный статус бонуса.');
      const bonusKopecks = bonusKopecksForCost(bonus.amount);
      const existingEarned = bonusKopecks > 0n
        ? await tx.costEvent.findFirst({ where: { sourceType: 'DESIGNER_BONUS_EARNED', sourceId: `designer-bonus:${bonus.id}`, sourceRevision: 1, entryType: 'ORIGINAL' }, select: { id: true } })
        : null;
      const qualification=await tx.designerBonusQualification.findUnique({where:{bonusId:bonus.id},select:{id:true}});
      let received=0n, contract=toKopecks(project.contractAmount??0);
      // EARN-02: once the right is earned, payout settlement must not depend on rechecking eligibility.
      if (!existingEarned && !qualification) {
        if (!await hasFullAcceptanceCoverage(tx, bonus.projectId)) {
          throw new ConflictError('Выплата бонуса заблокирована: полное исполнение договора не подтверждено.');
        }
        if(Number(bonus.amount)>0&&!bonus.designerId)throw new ConflictError('Укажите получателя бонуса.');
        received=await netConfirmedClientPaymentKopecks(tx,bonus.projectId);
        if (contract <= 0n || received < contract) {
          throw new ConflictError('Бонус выплачивается после полной подтверждённой оплаты договора.');
        }
      }
      if (bonusKopecks > 0n) {
        if (!actorId) throw new ValidationError('Укажите исполнителя для проведения бонуса.');
        const earned = await ensureDesignerBonusEarned(tx, bonus, actorId);
        const liability = await tx.performerLiability.findUniqueOrThrow({ where: { id: earned.liabilityId } });
        if (liability.outstandingKopecks > 0n) {
          await settlePerformerLiabilityInTx(tx, liability.id, `designer-bonus-paid:${bonus.id}`, {
            amountKopecks: liability.outstandingKopecks.toString(), payoutEventId: bonus.id,
          }, { id: actorId }, false);
        }
      }
      const updated=await tx.designerBonus.update({where:{id},data:{status:'paid',paidAt:new Date(),updatedAt:new Date()}});
      await audit(tx,actorId,'mark_paid',bonus,updated,{overrideUnmet,reason:reason??null,confirmedIncome:Number(received)/100,contractAmount:Number(contract)/100});
      return updated;
    });
  }

  /** FIN-C.2: earned unpaid liability balance from the authoritative performer ledger. */
  async getDesignerDebt(designerId: string): Promise<{ designerId: string; totalDebt: number; pendingCount: number }> {
    const liabilities = await prisma.performerLiability.findMany({
      where: {
        performerId: designerId,
        status: { in: ['OPEN', 'PARTIAL'] },
        outstandingKopecks: { gt: 0n },
        costEvent: { project: { deletedAt: null } },
      },
      select: { outstandingKopecks: true },
    });
    return {
      designerId,
      totalDebt: fromKopecks(liabilities.reduce((sum, row) => sum + row.outstandingKopecks, 0n)),
      pendingCount: liabilities.length,
    };
  }

  /** FIN-C.2: grouped earned outstanding liabilities; pending configuration is not debt. */
  async getDebtSummary(): Promise<Array<{ designerId: string; designerName: string; totalDebt: number; pendingCount: number }>> {
    const liabilities = await prisma.performerLiability.findMany({
      where: {
        performerId: { not: null },
        status: { in: ['OPEN', 'PARTIAL'] },
        outstandingKopecks: { gt: 0n },
        costEvent: { project: { deletedAt: null } },
      },
      select: { performerId: true, outstandingKopecks: true },
    });
    const performerIds = [...new Set(liabilities.map(l => l.performerId).filter((id): id is string => !!id))];
    const users = performerIds.length ? await prisma.user.findMany({ where: { id: { in: performerIds } }, select: { id: true, name: true, email: true } }) : [];
    const names = new Map(users.map(u => [u.id, u.name ?? u.email ?? 'Дизайнер']));

    // Группировка по дизайнеру.
    const byDesigner = new Map<string, { totalDebt: bigint; pendingCount: number; name: string }>();
    for (const liability of liabilities) {
      if (!liability.performerId) continue;
      const existing = byDesigner.get(liability.performerId) ?? { totalDebt: 0n, pendingCount: 0, name: names.get(liability.performerId) ?? 'Дизайнер' };
      existing.totalDebt += liability.outstandingKopecks;
      existing.pendingCount += 1;
      byDesigner.set(liability.performerId, existing);
    }

    return Array.from(byDesigner.entries())
      .sort(([,a], [,b]) => a.totalDebt < b.totalDebt ? 1 : a.totalDebt > b.totalDebt ? -1 : 0)
      .map(([designerId, v]) => ({
        designerId,
        designerName: v.name,
        totalDebt: fromKopecks(v.totalDebt),
        pendingCount: v.pendingCount,
      }));
  }

  async delete(id: string): Promise<DesignerBonus> {
    return prisma.designerBonus.delete({ where: { id } });
  }
}

function bonusKopecksForCost(value: unknown): bigint {
  try { return toKopecks(value ?? 0) } catch { throw new ValidationError('Некорректная сумма бонуса для финансового учёта.') }
}

export const designerBonuses = new DesignerBonusRepository();
export default designerBonuses;
