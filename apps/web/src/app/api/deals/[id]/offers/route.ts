/**
 * КП по сделке (CommercialOffer).
 *
 * GET  /api/deals/[id]/offers — список версий КП сделки
 * POST /api/deals/[id]/offers — создать новую версию КП
 *   body: { title?, amount?, status?, validUntil?, notes? }
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { offers } from '@/lib/db/offers'
import { deals } from '@/lib/db/deals'
import {crmActor,canUseContact} from '@/lib/auth/crm-scope'
import {isAdminOrDirector} from '@/lib/auth/permissions'
import { createOfferAtomic } from '@/lib/db/offer-mutations'
import { offerInput, mutationStatus } from '@/lib/db/offer-validation'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function GET(
  _request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const {actor:session,denied}=await crmActor();if(denied)return denied

    const deal = await deals.findUnique(id)
    if(!deal||(!isAdminOrDirector(session)&&deal.managerId!==session.id))return NextResponse.json({error:'Not found'},{status:404})

    const list = await offers.findByDeal(id)
    return NextResponse.json({ data: list })
  } catch (error) {
    console.error('Failed to fetch offers:', error)
    return NextResponse.json(
      { error: 'Failed to fetch offers', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const {actor:session,denied}=await crmActor();if(denied)return denied

    const deal = await deals.findUnique(id)
    if(!deal||(!isAdminOrDirector(session)&&deal.managerId!==session.id))return NextResponse.json({error:'Not found'},{status:404})

    const data = offerInput(await request.json(), true)
    const created = await createOfferAtomic(id, session, data)
    return NextResponse.json({ data: created }, { status: 201 })
  } catch (error) {
    console.error('Failed to create offer:', error)
    return NextResponse.json(
      { error: 'Failed to create offer', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: mutationStatus(error) }
    )
  }
}
