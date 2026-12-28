/**
 * Project Payments API (FIN-01)
 *
 * GET  /api/projects/[id]/payments — список этапов оплаты (с авто-созданием 70/30 при отсутствии)
 * POST /api/projects/[id]/payments — создать этап оплаты
 */

import { NextRequest, NextResponse } from 'next/server';
import { projectPayments, validateProjectPaymentPlan } from '@/lib/db/project-payments';
import { canRecordFinance } from '@/lib/auth/permissions';
import type { ProjectPaymentType } from '@/lib/db/project-payments';
import { getSession } from '@/lib/auth/session';
import { requireProjectPaymentAccess } from '@/lib/auth/project-payment-access';
import { mayRunLazyReadWrites } from '@/lib/auth/trusted-origin';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function GET(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id: projectId } = await params;
    const denied = await requireProjectPaymentAccess(await getSession(), { projectId });
    if (denied) return denied;
    // Авто-создать этапы 70/30, если их ещё нет (удобно для UI).
    // REL-03-FIX-03: только для обычного same-origin/не-браузерного чтения.
    const data = await mayRunLazyReadWrites(request)
      ? await projectPayments.ensureDefaultStages(projectId)
      : await projectPayments.findByProject(projectId);
    return NextResponse.json({ data, count: data.length });
  } catch (error) {
    console.error('Failed to list project payments:', error);
    return NextResponse.json(
      { error: 'Failed to list project payments', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id: projectId } = await params;
    const session=await getSession();
    if(!session)return NextResponse.json({error:'Unauthorized'},{status:401});
    if(!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const denied = await requireProjectPaymentAccess(session, { projectId });
    if (denied) return denied;
    const raw = await request.json().catch(()=>null);
    validateProjectPaymentPlan(raw);
    const body = raw;

    const created = await projectPayments.create(projectId, {
      paymentType: body.paymentType as ProjectPaymentType,
      plannedPercent: typeof body.plannedPercent === 'number' ? body.plannedPercent : undefined,
      plannedAmount: typeof body.plannedAmount === 'number' ? body.plannedAmount : undefined,
      dueDate: body.dueDate,
      notes: body.notes,
    });

    const data = await projectPayments.findById(created.id);
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) {
    console.error('Failed to create project payment:', error);
    const status =
      typeof error === 'object' && error !== null && 'statusCode' in error
        ? (error as { statusCode: number }).statusCode
        : 500;
    return NextResponse.json(
      { error: 'Failed to create project payment', message: error instanceof Error ? error.message : 'Unknown error' },
      { status }
    );
  }
}
