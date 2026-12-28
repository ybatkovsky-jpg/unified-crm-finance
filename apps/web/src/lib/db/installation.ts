import { lockFinancialWriter } from './financial-lock-order'
import { rethrowFinancialPeriodError } from './financial-period-error';
/**
 * InstallationRepository — progressive installation tracking (PROJ-10)
 *
 * Status machine: planned → advance_paid → started → completed (+ cancelled)
 *
 * Handles multi-entry installation visits per project with advance payment tracking.
 */

import { prisma } from './prisma';
import type { Installation, InstallationWorker, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type {SessionUser} from '@/lib/auth/session';
import {isAdminOrDirector} from '@/lib/auth/permissions';
import {freshLogisticsActor,lockInstallationProject,installationProjectScope,LogisticsForbidden} from './logistics-access';
import {requireOrderKickoff} from './order-kickoff';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { toKopecks } from '@/lib/finance/money';
import { postSingleAllocationOperationalCost } from './finance-cost';

export type InstallationStatus = 'planned' | 'advance_paid' | 'started' | 'completed' | 'cancelled';

const VALID_TRANSITIONS: Record<InstallationStatus, InstallationStatus[]> = {
  planned: ['advance_paid', 'started', 'cancelled'],
  advance_paid: ['started', 'cancelled'],
  started: ['completed', 'cancelled'],
  completed: [],
  cancelled: [],
};

const VALID_STATUSES: InstallationStatus[] = ['planned', 'advance_paid', 'started', 'completed', 'cancelled'];

export type InstallationCreateInput = {
  projectId: string;
  workerId?: string;
  number?: number;
  plannedStartDate?: Date | string | null;
  advancePercent?: number;
  advanceAmount?: number | null;
  cost?: number | null;
  costAllocationId?: string | null;
  notes?: string | null;
};

export type InstallationUpdateInput = {
  plannedStartDate?: Date | string | null;
  advancePercent?: number | null;
  advanceAmount?: number | null;
  cost?: number | null;
  costAllocationId?: string | null;
  notes?: string | null;
};

export class InstallationRepository {
  async create(data: InstallationCreateInput,actor:SessionUser): Promise<Installation> {
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
    actor=await freshLogisticsActor(tx,actor.id,'projects');
    await lockFinancialWriter(tx);
    await lockInstallationProject(tx,data.projectId,actor,'create');
    if(data.costAllocationId&&!await tx.acceptanceAllocation.findFirst({where:{id:data.costAllocationId,acceptanceAct:{projectId:data.projectId}},select:{id:true}}))throw new ValidationError('Распределение затрат не принадлежит проекту.')
    // Assignment belongs to the creation transaction, never to an
    // unscoped worker insert. Only active users with the installer role.
    if(data.workerId){
      const worker=await tx.user.findFirst({where:{id:data.workerId,isActive:true,deletedAt:null,UserRole:{some:{Role:{code:'installer'}}}},select:{id:true}});
      if(!worker)throw new NotFoundError('Монтажник не найден.');
    }
    // Auto-increment number within project
    const max = await tx.installation.aggregate({where:{projectId:data.projectId},_max:{number:true}});

    return tx.installation.create({
      data: {
        id: randomUUID(),
        projectId: data.projectId,
        number: data.number ?? (max._max.number??0)+1,
        status: 'planned',
        plannedStartDate: data.plannedStartDate ? new Date(data.plannedStartDate) : null,
        advancePercent: data.advancePercent ?? 30,
        advanceAmount: data.advanceAmount ?? null,
        cost: data.cost ?? null,
        costAllocationId: data.costAllocationId ?? null,
        notes: data.notes ?? null,
        ...(data.workerId?{InstallationWorker:{create:{id:randomUUID(),userId:data.workerId}}}:{}),
        updatedAt: new Date(),
      },
    });
    });
  }

  async findById(id: string,actor?:SessionUser): Promise<Installation | null> {
    return prisma.installation.findFirst({
      where: { id,...(actor?{Project:installationProjectScope(actor,'read')}:{}) },
      include: {
        InstallationWorker: {
          include: { User: { select: { id: true, name: true, email: true } } },
        },
      },
    });
  }

  async findByProject(projectId: string): Promise<Installation[]> {
    return prisma.installation.findMany({
      where: { projectId },
      orderBy: { number: 'asc' },
      include: {
        InstallationWorker: {
          include: { User: { select: { id: true, name: true, email: true } } },
        },
      },
    });
  }

  async update(id: string, data: InstallationUpdateInput,actor:SessionUser): Promise<Installation> {
    return prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient;
    actor=await freshLogisticsActor(tx,actor.id,'projects');
    await lockFinancialWriter(tx);
    await tx.$queryRaw`SELECT id FROM "Installation" WHERE id=${id} FOR UPDATE`;
    let inst=await tx.installation.findFirst({where:{id,Project:installationProjectScope(actor,'metadata')}});
    if(!inst)throw new NotFoundError('Заход на монтаж не найден.');
    await lockInstallationProject(tx,inst.projectId,actor,'metadata');
    // Re-read under the project lock so a concurrent completion cannot leave us with stale status/cost.
    inst=await tx.installation.findUniqueOrThrow({where:{id}});
    if(inst.status==='completed'){
      if(data.cost!==undefined&&(data.cost??null)!==(inst.cost==null?null:Number(inst.cost)))throw new ConflictError('Стоимость завершённого монтажа уже проведена; требуется корректирующая операция.')
      if(data.costAllocationId!==undefined&&(data.costAllocationId??null)!==(inst.costAllocationId??null))throw new ConflictError('Распределение затрат завершённого монтажа нельзя менять без корректирующей операции.')
    }
    if(data.plannedStartDate&&inst.actualEndDate&&new Date(data.plannedStartDate)>inst.actualEndDate)throw new ValidationError('Дата начала позже завершения.');
    const updateData: Prisma.InstallationUncheckedUpdateInput = {
      updatedAt: new Date(),
    };

    if (data.plannedStartDate !== undefined) {
      updateData.plannedStartDate = data.plannedStartDate ? new Date(data.plannedStartDate) : null;
    }
    if (data.advancePercent !== undefined && data.advancePercent !== null) updateData.advancePercent = data.advancePercent;
    if (data.advanceAmount !== undefined) updateData.advanceAmount = data.advanceAmount;
    if (data.cost !== undefined) updateData.cost = data.cost;
    if (data.costAllocationId !== undefined) {
      if (data.costAllocationId && !await tx.acceptanceAllocation.findFirst({ where: { id: data.costAllocationId, acceptanceAct: { projectId: inst.projectId } }, select: { id: true } })) throw new ValidationError('Распределение затрат не принадлежит проекту.');
      updateData.costAllocationId = data.costAllocationId;
    }
    if (data.notes !== undefined) updateData.notes = data.notes;

    return tx.installation.update({
      where: { id },
      data: updateData,
    });
    });
  }

  async delete(id:string,actor:SessionUser):Promise<Installation>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Prisma.TransactionClient;
      actor=await freshLogisticsActor(tx,actor.id,'projects');
      await lockFinancialWriter(tx);
      await tx.$queryRaw`SELECT id FROM "Installation" WHERE id=${id} FOR UPDATE`;
      const inst=await tx.installation.findFirst({where:{id,Project:installationProjectScope(actor,'metadata')}});
      if(!inst)throw new NotFoundError('Заход на монтаж не найден.');
      await lockInstallationProject(tx,inst.projectId,actor,'metadata');
      // Keep existing period guard error for closed historical periods.
      if(inst.status!=='planned'||inst.actualStartDate||inst.actualEndDate){
        if(inst.actualEndDate){
          try {
            await tx.$queryRaw`SELECT 1 FROM assert_financial_period_open(${inst.actualEndDate}::timestamp)`;
          } catch(error) {
            rethrowFinancialPeriodError(error);
          }
        }
        throw new ConflictError('Использованный монтаж нельзя удалить.');
      }
      if(await tx.installationWorker.count({where:{installationId:id}})||await tx.auditLog.count({where:{entityType:'installation',entityId:id}})||await tx.transaction.count({where:{projectId:inst.projectId,source:'installation_cost',externalId:id}}))throw new ConflictError('Монтаж имеет связанные записи.');
      return tx.installation.delete({where:{id}});
    });
  }

  async transitionStatus(
    id: string,
    newStatus: InstallationStatus,
    exception: { userId: string; reason: string } | undefined,
    actor:SessionUser,
  ): Promise<Installation> {
    if (!VALID_STATUSES.includes(newStatus)) {
      throw new ValidationError(`Invalid status: ${newStatus}`);
    }

    return prisma.$transaction(async extended => {
      const tx=extended as unknown as Prisma.TransactionClient;
      actor=await freshLogisticsActor(tx,actor.id,'projects');
      await lockFinancialWriter(tx);
      await tx.$queryRaw`SELECT id FROM "Installation" WHERE id=${id} FOR UPDATE`;
      const inst = await tx.installation.findFirst({
        where: { id,Project:installationProjectScope(actor,'installation-status') },
        include: { Project: { select: { contractAmount: true, deletedAt: true } } },
      });
      if (!inst || inst.Project.deletedAt) throw new NotFoundError('Заход на монтаж не найден.');

      await lockInstallationProject(tx,inst.projectId,actor,'installation-status');
      if(exception&&(!isAdminOrDirector(actor)||exception.userId!==actor.id))throw new LogisticsForbidden(403);
      if(newStatus==='started')await requireOrderKickoff(inst.projectId,tx);
      const allowed = VALID_TRANSITIONS[inst.status as InstallationStatus];
      if (!allowed || !allowed.includes(newStatus)) {
        throw new ConflictError(
          `Invalid status transition: ${inst.status} → ${newStatus}`
        );
      }

      if (newStatus === 'advance_paid' || newStatus === 'started') {
        const { _sum } = await tx.transaction.aggregate({
          where: { projectId: inst.projectId, type: 'income', status: 'confirmed', deletedAt: null },
          _sum: { amount: true },
        });
        const project = await tx.project.findUniqueOrThrow({where:{id:inst.projectId},select:{contractAmount:true}});
        const due = Math.round(Number(project.contractAmount ?? 0) * 100);
        const received = Math.round(Number(_sum.amount ?? 0) * 100);
        if (received < due) {
          if (newStatus !== 'started' || !exception) {
            throw new ConflictError('Остаток оплаты по заказу ещё не получен.');
          }
          await tx.auditLog.create({
            data: {
              id: randomUUID(),
              userId: exception.userId,
              entityType: 'installation',
              entityId: id,
              action: 'start_before_final_payment',
              metadata: { reason: exception.reason, unpaidAmount: (due - received) / 100 },
            },
          });
        }
      }

      const updateData: Prisma.InstallationUpdateInput = {
        status: newStatus,
        updatedAt: new Date(),
      };

      if (newStatus === 'started') {
        updateData.actualStartDate = new Date();
      }
      if (newStatus === 'completed') {
        updateData.actualEndDate = new Date();
      }

      const updated = await tx.installation.update({
        where: { id },
        data: updateData,
      });
      if(newStatus==='completed'&&inst.cost!==null){
        let amountKopecks:bigint;
        try{amountKopecks=toKopecks(inst.cost)}catch{throw new ValidationError('Некорректная стоимость монтажа для финансового учёта.')}
        if(amountKopecks>0n){
          const posted=await postSingleAllocationOperationalCost(tx,{
            projectId:inst.projectId,actorId:actor.id,costClass:'INSTALLATION',sourceType:'INSTALLATION_PERFORMED',
            sourceId:inst.id,sourceRevision:1,amountKopecks,occurredAt:updateData.actualEndDate as Date,allocationId:inst.costAllocationId,
          })
          if(!posted.posted)throw new ConflictError('Стоимость монтажа не отнесена к распределению: укажите распределение затрат в монтаже до завершения.')
        }
      }
      return updated;
    });
  }

  // ── Workers ──

  async addWorker(installationId: string, userId: string): Promise<InstallationWorker> {
    return prisma.installationWorker.create({
      data: {
        id: randomUUID(),
        installationId,
        userId,
      },
    });
  }

  async removeWorker(installationId: string, userId: string): Promise<void> {
    await prisma.installationWorker.deleteMany({
      where: { installationId, userId },
    });
  }

  async findWorkers(installationId: string): Promise<InstallationWorker[]> {
    return prisma.installationWorker.findMany({
      where: { installationId },
      include: { User: { select: { id: true, name: true, email: true } } },
    });
  }
}

export const installations = new InstallationRepository();
export default installations;
