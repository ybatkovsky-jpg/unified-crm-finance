/**
 * ApprovalRequestRepository — payment approval workflow (S05)
 *
 * Mirrors the procurement repository pattern. ApprovalRequest is generic
 * (type + entityId) but S05 drives it as type='payment' from an approved invoice.
 *
 * Status machine (PROC-30): pending → approved | rejected.
 *
 * Notifications (PROC-29): create() notifies active directors and admins;
 * decide() notifies the requester. Real email deferred to the worker.
 */

import { prisma } from './prisma';
import type { ApprovalRequest, User, Notification } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import type { Prisma } from '@prisma/client';
import { currentPaymentFingerprint, assertPaymentFingerprint } from './payment-fingerprint';

export { NotFoundError, ValidationError } from './errors';

export type ApprovalDecision = 'approved' | 'rejected';
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'revoked';

export type ApprovalRequestCreateInput = {
  type: string; // 'payment'
  entityId: string; // invoice id
  amount?: number;
  /** Server-derived restriction for roles without access to all projects. */
  projectManagerId?: string;
  requestedBy: string; // user id
  comment?: string;
};

export type ApprovalDecisionInput = {
  decision: ApprovalDecision;
  decidedBy: string; // user id
  comment?: string;
};

export type ApprovalRequestWithRelations = ApprovalRequest & {
  requester?: Pick<User, 'id' | 'name' | 'email'> | null;
  decider?: Pick<User, 'id' | 'name' | 'email'> | null;
};

export class ApprovalRequestRepository {
  /**
   * Create a pending approval request and notify the owner (PROC-28/29).
   */
  async create(data: ApprovalRequestCreateInput): Promise<ApprovalRequest> {
    if (data.type !== 'payment' || typeof data.entityId !== 'string' || !data.entityId.trim() || !data.requestedBy) {
      throw new ValidationError('Требуется заявка на оплату с идентификатором счёта.');
    }
    if (data.amount !== undefined && (typeof data.amount !== 'number' || !Number.isFinite(data.amount) ||
        data.amount <= 0 || !Number.isSafeInteger(Math.round(data.amount * 100)) ||
        Math.abs(data.amount - Math.round(data.amount * 100) / 100) > 0.000001)) {
      throw new ValidationError('Некорректная сумма заявки.');
    }

    return prisma.$transaction(async (tx) => {
      // Serialize all payment approval creations for the same invoice, including
      // concurrent requests. The invoice-payment route uses the same row lock.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "Invoice" WHERE "id" = ${data.entityId} FOR UPDATE
      `;
      if (!locked.length) throw new NotFoundError('Счёт не найден.');
      const invoice = await tx.invoice.findUnique({
        where: { id: data.entityId },
        include: { Project: { select: { managerId: true, deletedAt: true } } },
      });
      if (!invoice || invoice.Project.deletedAt ||
          (data.projectManagerId !== undefined && invoice.Project.managerId !== data.projectManagerId)) {
        throw new NotFoundError('Счёт не найден.');
      }
      if (invoice.status !== 'approved') throw new ConflictError('Счёт не одобрен.');
      const amount = Number(invoice.totalAmount);
      if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError('Сумма счёта должна быть положительной.');
      if (data.amount !== undefined && data.amount !== amount) {
        throw new ConflictError('Сумма счёта изменилась. Обновите данные и повторите запрос.');
      }
      const { _sum } = await tx.transaction.aggregate({
        where: { invoiceId: invoice.id, type: 'expense', status: 'confirmed', deletedAt: null },
        _sum: { amount: true },
      });
      // Existing PROC-28 UI requests the full invoice total. Partial approvals
      // require a separate business policy; do not silently approve the wrong amount.
      if (invoice.paidAt || Number(_sum.amount ?? 0) !== 0) {
        throw new ConflictError('Счёт уже оплачен полностью или частично.');
      }
      const existing = await tx.approvalRequest.findFirst({
        where: { type: 'payment', entityId: invoice.id, status: { in: ['pending', 'approved'] } },
        select: { id: true },
      });
      if (existing) throw new ConflictError('По этому счёту уже есть действующая заявка.');
      const paymentFingerprint = await currentPaymentFingerprint(tx as unknown as Prisma.TransactionClient, invoice);
      const request = await tx.approvalRequest.create({
        data: {
          id: randomUUID(),
          type: 'payment',
          entityId: invoice.id,
          status: 'pending',
          amount,
          paymentFingerprint,
          requestedBy: data.requestedBy,
          comment: data.comment,
        },
      });
      // Only existing active approvers are notified, never synthetic users.
      const approvers = await tx.user.findMany({
        where: { isActive: true, deletedAt: null, UserRole: { some: { Role: { code: { in: ['admin', 'director'] } } } } },
        select: { id: true },
      });
      if (approvers.length) {
        await tx.notification.createMany({
          data: approvers.map(owner => ({
            id: randomUUID(),
            userId: owner.id,
            type: 'approval_request',
            title: 'Новая заявка на согласование (payment)',
            message: data.comment
              ? `Заявка ${request.id.slice(0, 8)}: ${data.comment}`
              : `Заявка ${request.id.slice(0, 8)} ожидает согласования`,
            level: 'info',
            link: `/procurement/approvals/${request.id}`,
          })),
        });
      }
      return request;
    });
  }

  async findById(id: string,participantId?:string): Promise<ApprovalRequestWithRelations | null> {
    const request = await prisma.approvalRequest.findFirst({ where: { id,...(participantId?{OR:[{requestedBy:participantId},{decidedBy:participantId}]}:{}) } });
    if (!request) return null;
    // Relations are auto-named (User_ApprovalRequest_*); fetch users manually.
    const userIds = [request.requestedBy, ...(request.decidedBy ? [request.decidedBy] : [])];
    const users = await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } });
    const userMap = new Map(users.map((u) => [u.id, u]));
    return {
      ...request,
      requester: userMap.get(request.requestedBy) ?? null,
      decider: request.decidedBy ? userMap.get(request.decidedBy) ?? null : null,
    };
  }

  async findMany(filters: { status?: ApprovalStatus | string; type?: string; participantId?: string } = {}): Promise<ApprovalRequestWithRelations[]> {
    // Map the named relation includes; Prisma uses the relation alias names.
    const rows = await prisma.approvalRequest.findMany({
      where: { status: filters.status, type: filters.type, ...(filters.participantId ? { OR: [{ requestedBy: filters.participantId }, { decidedBy: filters.participantId }] } : {}) },
      orderBy: { requestedAt: 'desc' },
    });
    // Fetch related users in one pass
    const userIds = new Set<string>();
    rows.forEach((r) => {
      userIds.add(r.requestedBy);
      if (r.decidedBy) userIds.add(r.decidedBy);
    });
    const users = await prisma.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true, email: true } });
    const userMap = new Map(users.map((u) => [u.id, u]));
    return rows.map((r) => ({
      ...r,
      requester: userMap.get(r.requestedBy) ?? null,
      decider: r.decidedBy ? userMap.get(r.decidedBy) ?? null : null,
    })) as ApprovalRequestWithRelations[];
  }

  async findPending(type?: string): Promise<ApprovalRequestWithRelations[]> {
    return this.findMany({ status: 'pending', type });
  }

  /**
   * Decide an approval: approve or reject with optional comment (PROC-30).
   * Notifies the requester of the decision.
   */
  async decide(id: string, input: ApprovalDecisionInput): Promise<ApprovalRequest> {
    if (!['approved', 'rejected'].includes(input.decision)) {
      throw new ValidationError(`Invalid decision: ${input.decision}`);
    }
    const request = await prisma.approvalRequest.findUnique({ where: { id } });
    if (!request) throw new NotFoundError('ApprovalRequest not found');

    const updated = await prisma.$transaction(async tx => {
      if (input.decision === 'approved') {
        if (request.type !== 'payment') throw new ValidationError('Неподдерживаемый тип заявки.');
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "Invoice" WHERE "id" = ${request.entityId} FOR UPDATE
        `;
        if (!locked.length) throw new ConflictError('Счёт не найден.');
        const invoice = await tx.invoice.findUnique({
          where: { id: request.entityId },
          include: { Project: { select: { deletedAt: true } } },
        });
        if (!invoice || invoice.Project.deletedAt || invoice.status !== 'approved' || invoice.paidAt ||
            request.amount == null || Number(request.amount) <= 0 ||
            Math.round(Number(request.amount) * 100) !== Math.round(Number(invoice.totalAmount) * 100)) {
          throw new ConflictError('Счёт изменился или уже оплачен. Отклоните заявку и создайте новую.');
        }
        assertPaymentFingerprint(request.paymentFingerprint, await currentPaymentFingerprint(tx as unknown as Prisma.TransactionClient, invoice));
        const { _sum } = await tx.transaction.aggregate({
          where: { invoiceId: invoice.id, type: 'expense', status: 'confirmed', deletedAt: null },
          _sum: { amount: true },
        });
        if (Number(_sum.amount ?? 0) !== 0) throw new ConflictError('Счёт уже частично оплачен.');
      }
      const changed = await tx.approvalRequest.updateMany({
        where: { id, status: 'pending' },
        data: {
          status: input.decision,
          decidedBy: input.decidedBy,
          decidedAt: new Date(),
          comment: input.comment,
        },
      });
      if (changed.count !== 1) throw new ConflictError('По заявке уже принято решение.');
      return tx.approvalRequest.findUniqueOrThrow({ where: { id } });
    });

    // Notify the requester of the decision
    await prisma.notification.create({
      data: {
        id: randomUUID(),
        userId: request.requestedBy,
        type: 'approval_decision',
        title: input.decision === 'approved' ? 'Заявка одобрена' : 'Заявка отклонена',
        message: `Заявка ${id.slice(0, 8)}: ${input.decision === 'approved' ? 'одобрена' : 'отклонена'}${input.comment ? ` — ${input.comment}` : ''}`,
        level: input.decision === 'approved' ? 'success' : 'warning',
        link: `/procurement/approvals/${id}`,
      },
    }).catch(() => {
      /* notification is best-effort */
    });

    return updated;
  }

  /** List notifications for a user (PROC-29 in-app surface). */
  async findNotifications(userId: string, unreadOnly = false): Promise<Notification[]> {
    return prisma.notification.findMany({
      where: { userId, ...(unreadOnly ? { isRead: false } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
}

/** Singleton instance */
export const approvals = new ApprovalRequestRepository();
export default approvals;
