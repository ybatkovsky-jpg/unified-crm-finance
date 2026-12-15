/**
 * Bank Statements List API (FIN-02)
 *
 * GET /api/finance/statements — список выписок
 */

import { NextRequest, NextResponse } from 'next/server';
import { bankStatements } from '@/lib/db/bank-statements';
import { getSession } from '@/lib/auth/session';
import { requireSectionWrite,canRecordFinance } from '@/lib/auth/permissions';

export async function GET(_request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession();
    const denied = requireSectionWrite(session, 'finance');
    if (denied) return denied;
    if (!session || !canRecordFinance(session)) return NextResponse.json({error:'Forbidden'},{status:403});

    const data = await bankStatements.list();
    return NextResponse.json({ data, count: data.length });
  } catch (error) {
    console.error('Failed to list bank statements:', error);
    return NextResponse.json(
      { error: 'Failed to list bank statements', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    );
  }
}
