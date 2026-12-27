/**
 * Project Payment Record API (FIN-01)
 *
 * POST /api/project-payments/[id]/record — зафиксировать платёж по этапу.
 *
 * Тело: { amount, paymentMethod?, transactionDate?, description? }
 * Создаёт Transaction(income) и обновляет receivedAmount/status этапа.
 */

import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/db/prisma';
import { projectPayments } from '@/lib/db/project-payments';
import type { PaymentMethod } from '@/lib/db/project-payments';
import { notifyPaymentReceived } from '@/lib/notifications/events';
import { getSession } from '@/lib/auth/session';
import { requireProjectPaymentAccess } from '@/lib/auth/project-payment-access';
import { canRecordFinance } from '@/lib/auth/permissions';
import { validBudgetAmount } from '@/lib/db/budget-validation';
import { validPaymentDate } from '@/lib/db/cashflow-validation';
import { SESSION_COOKIE } from '@/lib/auth/cookies';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const session = await getSession();
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401});
    if (!canRecordFinance(session)) return NextResponse.json({error:'Forbidden'},{status:403});
    const { id } = await params;
    const denied = await requireProjectPaymentAccess(session, { paymentId: id });
    if (denied) return denied;
    if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 });

    const body = await request.json().catch(()=>null);
    if (!body || typeof body !== 'object' || Array.isArray(body) || !validBudgetAmount(body.amount) || (body.transactionDate!==undefined&&!validPaymentDate(body.transactionDate)) || (body.paymentMethod!==undefined&&!['cash','bank','card'].includes(body.paymentMethod))) return NextResponse.json({error:'Validation failed'},{status:400});

    if ((body.idempotencyKey!==undefined&&(typeof body.idempotencyKey!=='string'||!(/^[A-Za-z0-9_-]{16,128}$/).test(body.idempotencyKey))) || (body.description!==undefined&&(typeof body.description!=='string'||body.description.length>2000))) return NextResponse.json({error:'Validation failed'},{status:400});
    if (typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0 ||
        Math.abs(Math.round(body.amount * 100) / 100 - body.amount) > 0.000001) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'amount must be a positive number' },
        { status: 400 }
      );
    }

    const paymentInput = {
      amount: body.amount,
      paymentMethod: body.paymentMethod as PaymentMethod | undefined,
      transactionDate: body.transactionDate,
      description: body.description,
      idempotencyKey: body.idempotencyKey,
    };
    const updated = process.env.AUTH_TRUSTED_PUBLIC_KEY
      ? await projectPayments.recordPayment(id, paymentInput, session.id, request.cookies.get(SESSION_COOKIE)?.value)
      : await projectPayments.recordPayment(id, paymentInput, session.id);

    // PLAT-02: уведомление о поступлении оплаты клиента (директору + менеджеру).
    void (async () => {
      try {
        const [project, director] = await Promise.all([
          prisma.project.findUnique({ where: { id: updated.projectId }, select: { name: true, managerId: true } }),
          prisma.user.findFirst({
            where: { deletedAt: null, isActive: true, UserRole: { some: { Role: { code: 'director' } } } },
            select: { id: true },
          }),
        ])
        const userIds = [director?.id, project?.managerId].filter((x): x is string => !!x)
        if (userIds.length && project) {
          await notifyPaymentReceived(userIds, project.name, body.amount, updated.projectId)
        }
      } catch (err) {
        console.error('[project-payment record] notification failed:', err)
      }
    })()

    await syncDealWorkflowAfterChange({ projectId: updated.projectId }, session.id);
    const data = await projectPayments.findById(updated.id);
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) {
    console.error('Failed to record project payment:', error);
    const status =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
    return NextResponse.json(
      { error: 'Failed to record project payment', message: error instanceof Error ? error.message : 'Unknown error' },
      { status }
    );
  }
}
