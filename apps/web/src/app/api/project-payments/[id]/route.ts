/**
 * Project Payment stage API (FIN-01)
 *
 * PATCH  /api/project-payments/[id] — изменить план этапа (% или фиксированная сумма)
 * DELETE /api/project-payments/[id] — удалить этап
 */

import { NextRequest, NextResponse } from 'next/server';
import { projectPayments, validateProjectPaymentPlan } from '@/lib/db/project-payments';
import { canRecordFinance } from '@/lib/auth/permissions';
import { getSession } from '@/lib/auth/session';
import { requireProjectPaymentAccess } from '@/lib/auth/project-payment-access';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
import { SESSION_COOKIE } from '@/lib/auth/cookies';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function PATCH(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const session=await getSession();
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const denied = await requireProjectPaymentAccess(session, { paymentId: id });
    if (denied) return denied;
    const raw=await request.json().catch(()=>null);
    validateProjectPaymentPlan(raw,true);
    const body=raw;

    const updated = await projectPayments.update(id, {
      paymentType: body.paymentType,
      plannedPercent: typeof body.plannedPercent === 'number' ? body.plannedPercent : undefined,
      plannedAmount: typeof body.plannedAmount === 'number' ? body.plannedAmount : undefined,
      dueDate: body.dueDate,
      notes: body.notes,
    }, session.id);

    return NextResponse.json({ data: updated });
  } catch (error) {
    console.error('Failed to update project payment:', error);
    const status =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
    return NextResponse.json(
      { error: 'Failed to update project payment', message: error instanceof Error ? error.message : 'Unknown error' },
      { status }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const session=await getSession();
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const denied = await requireProjectPaymentAccess(session, { paymentId: id });
    if (denied) return denied;
    if (process.env.AUTH_TRUSTED_PUBLIC_KEY) await projectPayments.delete(id, _request.cookies.get(SESSION_COOKIE)?.value, session.id);
    else await projectPayments.delete(id, undefined, session.id);
    return NextResponse.json({ data: { id } });
  } catch (error) {
    return mapErrorToResponse(error, 'delete payment stage');
  }
}
