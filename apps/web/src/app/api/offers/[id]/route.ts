/**
 * Одно КП (CommercialOffer).
 *
 * GET    /api/offers/[id]
 * PATCH  /api/offers/[id]  — title/amount/status/validUntil/notes
 * DELETE /api/offers/[id]
 */

import { NextRequest, NextResponse } from 'next/server'
import { changeOfferAtomic } from '@/lib/db/offer-mutations'
import { offerInput, mutationStatus } from '@/lib/db/offer-validation'
import { offers } from '@/lib/db/offers'
import {crmActor,canUseDeal} from '@/lib/auth/crm-scope'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function GET(
  _request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const {actor,denied}=await crmActor();if(denied)return denied

    const offer = await offers.findById(id)
    if(!offer||!await canUseDeal(actor,offer.dealId))return NextResponse.json({error:'Not found'},{status:404})

    return NextResponse.json({ data: offer })
  } catch (error) {
    console.error('Failed to fetch offer:', error)
    return NextResponse.json(
      { error: 'Failed to fetch offer', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const {actor,denied}=await crmActor();if(denied)return denied

    const existing = await offers.findById(id)
    if(!existing||!await canUseDeal(actor,existing.dealId))return NextResponse.json({error:'Not found'},{status:404})

    const data = offerInput(await request.json())
    const updated = await changeOfferAtomic(id, existing.dealId, actor, data)
    return NextResponse.json({ data: updated })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    const status = mutationStatus(error)
    if (status === 500) console.error('Failed to update offer:', error)
    return NextResponse.json({ error: 'Failed to update offer', message }, { status })
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params
    const {actor,denied}=await crmActor();if(denied)return denied

    const existing = await offers.findById(id)
    if(!existing||!await canUseDeal(actor,existing.dealId))return NextResponse.json({error:'Not found'},{status:404})

    await changeOfferAtomic(id, existing.dealId, actor, null)
    return NextResponse.json({ data: { id }, message: 'Offer deleted' })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'
    const status = mutationStatus(error)
    if (status === 500) console.error('Failed to delete offer:', error)
    return NextResponse.json({ error: 'Failed to delete offer', message }, { status })
  }
}
