import { NextRequest, NextResponse } from 'next/server';
import { budgets } from '@/lib/db/budgets';
import { getSession } from '@/lib/auth/session';
import { requireSectionAccess, canRecordFinance } from '@/lib/auth/permissions';
import { canViewAllProjects } from '@/lib/auth/roles';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
import { budgetId, validBudgetPeriod, validateBudgetBody } from '@/lib/db/budget-validation';
import { prisma } from '@/lib/db/prisma';
import { projectBudgetView } from '@/lib/finance/effective-budget';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionAccess(session, 'finance');
    if (denied) return denied;
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const sp = request.nextUrl.searchParams;
    const projectId = sp.get('projectId');
    const categoryId = sp.get('categoryId');
    const period = sp.get('period');
    const org = sp.get('org') === '1';
    if ((projectId !== null && !budgetId(projectId)) || (categoryId !== null && !budgetId(categoryId)) ||
        (period !== null && !validBudgetPeriod(period)) || (org && (!period || projectId)) || (!period && !projectId)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Укажите корректный проект или период.' }, { status: 400 });
    }
    const scope = { managerId: canViewAllProjects(session.roleCodes) ? undefined : session.id, includeOrg: canRecordFinance(session) };
    if (org && !scope.includeOrg) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    if (projectId) {
      const project = await prisma.project.findFirst({ where: { id: projectId, deletedAt: null, ...(scope.managerId ? { managerId: scope.managerId } : {}) }, select: { id: true } });
      if (!project) return NextResponse.json({ error: 'Not found' }, { status: 404 });
      const data = await budgets.findByProject(projectId, { categoryId: categoryId ?? undefined, period: period ?? undefined }, scope);
      return NextResponse.json({ data, count: data.length, ...(!period ? { effectivePlan: projectBudgetView(data) } : {}) });
    }
    const data = org ? await budgets.findOrgByPeriod(period!) : await budgets.findByPeriod(period!, scope);
    const filtered = categoryId ? data.filter(row => row.categoryId === categoryId) : data;
    return NextResponse.json({ data: filtered, count: filtered.length });
  } catch (error) { return mapErrorToResponse(error, 'list budgets'); }
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionAccess(session, 'accounting');
    if (denied) return denied;
    if (!session || !canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    const body = validateBudgetBody(await request.json().catch(() => null));
    const data = await budgets.create({ projectId: body.projectId ?? null, categoryId: body.categoryId!, amount: body.amount!, period: body.period!, note: body.note ?? null }, session.id);
    return NextResponse.json({ data }, { status: 201 });
  } catch (error) { return mapErrorToResponse(error, 'create budget'); }
}
