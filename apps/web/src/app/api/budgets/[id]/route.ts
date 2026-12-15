import { NextRequest, NextResponse } from 'next/server';
import { budgets } from '@/lib/db/budgets';
import { getSession } from '@/lib/auth/session';
import { requireSectionAccess, canRecordFinance, isAdminOrDirector } from '@/lib/auth/permissions';
import { canViewAllProjects } from '@/lib/auth/roles';
import { validateBudgetBody } from '@/lib/db/budget-validation';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
type Params = { params: Promise<{ id: string }> };

export async function GET(_request: NextRequest, { params }: Params): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionAccess(session, 'finance');
    if (denied) return denied;
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const { id } = await params;
    const data = await budgets.findById(id, { managerId: canViewAllProjects(session.roleCodes) ? undefined : session.id, includeOrg: canRecordFinance(session) });
    return data ? NextResponse.json({ data }) : NextResponse.json({ error: 'Not found' }, { status: 404 });
  } catch (error) { return mapErrorToResponse(error, 'get budget'); }
}

export async function PATCH(request: NextRequest, { params }: Params): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionAccess(session, 'accounting');
    if (denied) return denied;
    if (!session || !canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const { id } = await params;
    const body = validateBudgetBody(await request.json().catch(() => null), true);
    const data = await budgets.update(id, body, session.id);
    return NextResponse.json({ data });
  } catch (error) { return mapErrorToResponse(error, 'update budget'); }
}

export async function DELETE(_request: NextRequest, { params }: Params): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionAccess(session, 'accounting');
    if (denied) return denied;
    if (!session || !isAdminOrDirector(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const { id } = await params;
    const data = await budgets.delete(id, session.id);
    return NextResponse.json({ data, message: 'Budget deleted successfully' });
  } catch (error) { return mapErrorToResponse(error, 'delete budget'); }
}
