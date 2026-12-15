import { NextRequest, NextResponse } from 'next/server';
import { cashflowPayments, type CashFlowPaymentFilters } from '@/lib/db/cashflow-payments';
import { getSession } from '@/lib/auth/session';
import { requireSectionAccess, canRecordFinance } from '@/lib/auth/permissions';
import { canViewAllProjects } from '@/lib/auth/roles';
import { parsePaymentPlan, validPaymentDate, paymentTypes, paymentStatuses, type PaymentPlanInput, type PaymentStatus, type PaymentType } from '@/lib/db/cashflow-validation';
import { budgetId } from '@/lib/db/budget-validation';
import { ValidationError } from '@/lib/db/errors';
import { mapErrorToResponse } from '@/lib/api/error-mapping';

export async function GET(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionAccess(session,'finance'); if (denied) return denied;
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401});
    const scope = {managerId:canViewAllProjects(session.roleCodes)?undefined:session.id,includeOrg:canRecordFinance(session)};
    const sp = request.nextUrl.searchParams;
    const filters: CashFlowPaymentFilters = {};
    for (const key of ['projectId','counterpartyId','status','type','dateFrom','dateTo','dueBefore'] as const) {
      const value = sp.get(key); if (value !== null) filters[key] = value;
    }
    if ((filters.projectId !== undefined && !budgetId(filters.projectId)) ||
        (filters.counterpartyId !== undefined && !budgetId(filters.counterpartyId)) ||
        (filters.status !== undefined && !paymentStatuses.includes(filters.status as PaymentStatus)) ||
        (filters.type !== undefined && !paymentTypes.includes(filters.type as PaymentType)) ||
        [filters.dateFrom,filters.dateTo,filters.dueBefore].some(v=>v!==undefined&&!validPaymentDate(v)) ||
        (filters.dateFrom && filters.dateTo && Date.parse(filters.dateFrom)>Date.parse(filters.dateTo))) throw new ValidationError('Некорректные фильтры.');
    const skipRaw=sp.get('skip')??'0', takeRaw=sp.get('take')??'100';
    const skip=Number(skipRaw), take=Number(takeRaw);
    if (!/^\d+$/.test(skipRaw)||!/^\d+$/.test(takeRaw)||!Number.isSafeInteger(skip)||!Number.isSafeInteger(take)||take<1||take>500) throw new ValidationError('Некорректная пагинация.');
    const [data,count]=await Promise.all([cashflowPayments.findWithFilters(filters,skip,take,scope),cashflowPayments.countWithFilters(filters,scope)]);
    return NextResponse.json({data,count});
  } catch(error) { return mapErrorToResponse(error,'list cashflow payments'); }
}
export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session=await getSession();
    const denied=requireSectionAccess(session,'accounting'); if(denied)return denied;
    if(!session||!canRecordFinance(session))return NextResponse.json({error:'Forbidden'},{status:403});
    const data=await cashflowPayments.create(parsePaymentPlan(await request.json().catch(()=>null)) as PaymentPlanInput,session.id);
    return NextResponse.json({data},{status:201});
  } catch(error) { return mapErrorToResponse(error,'create cashflow payment'); }
}
