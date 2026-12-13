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
};

export type PaymentCoverage = {
  total: number;
  received: number;
  percent: number;
  prepaymentMet: boolean;
  fullyPaid: boolean;
};

/** Найти доходную категорию (type=income) — для создаваемой Transaction платежа. */
async function findIncomeCategory(): Promise<string> {
  const cat = await prisma.category.findFirst({ where: { type: 'income' } });
  if (!cat) throw new ConflictError('Нет доходной категории (type=income) — заведите категорию «Выручка»');
  return cat.id;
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
    const project = await prisma.project.findUnique({
      where: { id: projectId },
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

  /**
   * Зафиксировать платёж по этапу: создаёт Transaction(income) и обновляет этап.
   * Принимает частичные платежи (receivedAmount накапливается). Платежи можно
   * фиксировать неограниченное количество раз — этап не блокируется после полной оплаты.
   */
  async recordPayment(id: string, input: RecordPaymentInput, actorId: string): Promise<ProjectPayment> {
    const stage = await prisma.projectPayment.findUnique({
      where: { id },
      include: { Project: { select: { id: true, contactId: true } } },
    });
    if (!stage) throw new NotFoundError('Project payment not found');
    if (input.amount <= 0) {
      throw new ValidationError('Сумма платежа должна быть положительной');
    }

    const now = new Date();
    const txDate = input.transactionDate ? new Date(input.transactionDate) : now;
    const categoryId = await findIncomeCategory();

    // Создаём Transaction(income), связанную с проектом и этапом.
    return prisma.$transaction(async (tx) => {
      const transaction = await tx.transaction.create({
        data: {
          id: randomUUID(),
          projectId: stage.Project.id,
          categoryId,
          counterpartyId: null, // клиентская сторона — через Contact; оставляем null на уровне Transaction
          createdBy: actorId,
          date: txDate,
          amount: input.amount,
          type: 'income',
          description: input.description ?? projectPaymentDescription(stage.paymentType),
          source: 'manual',
          paymentMethod: input.paymentMethod ?? null,
          paymentType: stage.paymentType,
          updatedAt: now,
        },
      });

      // Обновляем этап: накапливаем receivedAmount, пересчитываем статус.
      const received = await tx.projectPayment.update({
        where: { id },
        data: { receivedAmount: { increment: input.amount }, transactionId: transaction.id },
      });
      const newReceived = Number(received.receivedAmount);
      const planned = Number(received.plannedAmount);
      const newStatus: ProjectPaymentStatus =
        Math.round(newReceived * 100) >= Math.round(planned * 100) ? 'paid' : 'partial';

      return tx.projectPayment.update({
        where: { id },
        data: {
          paymentMethod: input.paymentMethod ?? received.paymentMethod,
          status: newStatus,
          receivedAt: newStatus === 'paid' ? (received.receivedAt ?? txDate) : received.receivedAt,
          updatedAt: now,
        },
      });
    });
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
    const stage = await prisma.projectPayment.findUnique({
      where: { id },
      include: { Project: { select: { contractAmount: true } } },
    });
    if (!stage) throw new NotFoundError('Project payment not found');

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

    return prisma.projectPayment.update({ where: { id }, data: updateData });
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
