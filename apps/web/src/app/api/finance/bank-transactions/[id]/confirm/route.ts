/**
 * Bank Transaction Confirm API (FIN-02)
 *
 * POST /api/finance/bank-transactions/[id]/confirm — ручное подтверждение сопоставления.
 *
 * Тело: { invoiceId } для расхода или { projectPaymentId } для поступления.
 */

import { NextRequest, NextResponse } from 'next/server';
import { confirmMatch } from '@/lib/finance/matching-engine';
import { getSession } from '@/lib/auth/session';
import { requireSectionWrite, canRecordFinance } from '@/lib/auth/permissions';
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow';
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
    const denied = requireSectionWrite(session, 'finance');
    if (denied) return denied;
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });

    const { id } = await params;
    const body = await request.json().catch(() => ({}));

    const matchInput = {
      invoiceId: typeof body?.invoiceId === 'string' ? body.invoiceId : undefined,
      projectPaymentId: typeof body?.projectPaymentId === 'string' ? body.projectPaymentId : undefined,
    };
    const result = process.env.AUTH_TRUSTED_PUBLIC_KEY
      ? await confirmMatch(id, matchInput, session, request.cookies.get(SESSION_COOKIE)?.value)
      : await confirmMatch(id, matchInput, session);

    const { projectId, ...data } = result;
    if (body?.projectPaymentId && !data.replayed) await syncDealWorkflowAfterChange({ projectId }, session.id);
    return NextResponse.json({ data }, { status: data.replayed ? 200 : 201 });
  } catch (error) {
    console.error('Failed to confirm bank transaction match:', error);
    const status =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
    return NextResponse.json(
      { error: 'Failed to confirm match', message: error instanceof Error ? error.message : 'Unknown error' },
      { status }
    );
  }
}
