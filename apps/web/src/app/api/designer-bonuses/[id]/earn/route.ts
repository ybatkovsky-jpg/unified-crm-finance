import { NextRequest, NextResponse } from 'next/server'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { getSession } from '@/lib/auth/session'
import { canRecordFinance } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

type Params = { params: Promise<{ id: string }> }

/** Fix the earned-bonus right: COGS expense + OPEN performer liability, without payout. */
export async function POST(_request: NextRequest, { params }: Params): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    if (!canRecordFinance(session)) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const { id } = await params
    const bonus = await designerBonuses.earn(id, session.id)
    return NextResponse.json({ data: await designerBonuses.findById(bonus.id) })
  } catch (error) {
    return mapErrorToResponse(error, 'earn designer bonus')
  }
}
