/**
 * Finance Debts API (FIN-05)
 *
 * GET /api/finance/debts — дебиторская и кредиторская задолженность.
 */

import { NextRequest, NextResponse } from 'next/server';
import { debts } from '@/lib/db/debts';
import { getSession } from '@/lib/auth/session';
import { requireSectionWrite,canRecordFinance } from '@/lib/auth/permissions';
import { canViewAllProjects } from '@/lib/auth/roles';

export async function GET(_request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionWrite(session, 'finance');
    if (denied) return denied;

    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401});
    const data = await debts.getSummary(canViewAllProjects(session.roleCodes)?undefined:session.id,canRecordFinance(session));
    return NextResponse.json({ data });
  } catch (error) {
    console.error('Failed to get debts summary:', error);
    return NextResponse.json(
      { error: 'Failed to get debts summary', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}
