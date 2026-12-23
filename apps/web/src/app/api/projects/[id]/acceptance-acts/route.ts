import { NextRequest, NextResponse } from 'next/server'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import {
  logisticsActor,
  logisticsError
} from '@/lib/db/logistics-access'

type Params = {
  params: Promise<{ id: string }>
}

export async function GET(
  _request: NextRequest,
  { params }: Params
) {
  try {
    const actor = await logisticsActor('projects')
    const { id } = await params

    return NextResponse.json({
      data: await acceptanceActs.listByProject(
        id, actor
      )
    })
  } catch (e) {
    return logisticsError(e, 'list acceptance acts')
  }
}

export async function POST(
  request: NextRequest,
  { params }: Params
) {
  try {
    const actor = await logisticsActor('projects')
    const { id } = await params

    const result =
      await acceptanceActs.createAdditional(
        id,
        request.headers.get('Idempotency-Key') ?? '',
        await request.json().catch(() => null),
        actor
      )

    return NextResponse.json(
      { data: result.data },
      { status: result.created ? 201 : 200 }
    )
  } catch (e) {
    return logisticsError(e, 'create acceptance act')
  }
}
