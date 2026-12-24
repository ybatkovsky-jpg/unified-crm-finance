import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { canViewAllProjects } from '@/lib/auth/roles'
import { receivablePositions } from '@/lib/db/receivable-positions'

type Params = { params: Promise<{ id: string }> }
/** FIN-C.4 read-only derived position; no finance ledger writes. */
export async function GET(_request: NextRequest, { params }: Params) {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'finance')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    const data = await receivablePositions.getProjectPosition(id, canViewAllProjects(session.roleCodes) ? undefined : session.id)
    if (!data) return NextResponse.json({ error: 'Not found', message: 'Проект не найден.' }, { status: 404 })
    return NextResponse.json({ data })
  } catch (error) {
    console.error('Failed to get project receivable position:', error)
    return NextResponse.json({ error: 'Failed', message: error instanceof Error ? error.message : 'Unknown error' }, { status: 500 })
  }
}
