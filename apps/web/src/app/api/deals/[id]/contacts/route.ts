/**
 * Deal Contacts API — связь сделки с контактными лицами.
 *
 * GET    /api/deals/:id/contacts          — список контактов сделки
 * POST   /api/deals/:id/contacts          — добавить:
 *   - простой режим: { contactId, role }
 *   - создание физлица: { mode: 'individual', person, role }
 *   - создание организации+сотрудники: { mode: 'company', company, employees, companyRole }
 * DELETE /api/deals/:id/contacts?contactId=&role= — отвязать (не удаляет Contact)
 */

import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db/prisma'
import { dealContacts } from '@/lib/db/deal-contacts'
import { deals } from '@/lib/db/deals'
import {crmActor,canUseContact} from '@/lib/auth/crm-scope'
import {isAdminOrDirector} from '@/lib/auth/permissions'
import {
  addIndividualToDeal,
  addCompanyWithEmployeesToDeal,
  unlinkContactFromDeal,
} from '@/lib/services/deal-contact-service'

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const {actor:session,denied}=await crmActor();if(denied)return denied

    const { id } = await params
    const deal = await deals.findUnique(id)
    if(!deal||(!isAdminOrDirector(session)&&deal.managerId!==session.id))return NextResponse.json({error:'Not found'},{status:404})

    const items = await dealContacts.listByDeal(id)
    return NextResponse.json({ data: items })
  } catch (error) {
    console.error('Failed to fetch deal contacts:', error)
    return NextResponse.json(
      { error: 'Failed to fetch deal contacts', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const {actor:session,denied}=await crmActor();if(denied)return denied

    const { id } = await params
    const deal = await deals.findUnique(id)
    if(!deal||(!isAdminOrDirector(session)&&deal.managerId!==session.id))return NextResponse.json({error:'Not found'},{status:404})

    const body = await request.json()

    // ── Режим: создание физлица с паспортом ──
    if (body.mode === 'individual') {
      if(body.existingContactId&&!await canUseContact(session,body.existingContactId))return NextResponse.json({error:'Not found'},{status:404})
      const result = await addIndividualToDeal(id, body,deal.managerId??session.id)
      return NextResponse.json({ data: result }, { status: 201 })
    }

    // ── Режим: организация + сотрудники ──
    if (body.mode === 'company') {
      const ids=[body.company?.existingCompanyId,...(Array.isArray(body.employees)?body.employees.map((e:{existingContactId?:string})=>e.existingContactId):[])].filter(Boolean)
      for(const contactId of ids)if(!await canUseContact(session,contactId))return NextResponse.json({error:'Not found'},{status:404})
      const result = await addCompanyWithEmployeesToDeal(id, body,deal.managerId??session.id)
      return NextResponse.json({ data: result }, { status: 201 })
    }

    // ── Простой режим: привязать существующий контакт с ролью ──
    const contactId = body.contactId
    const role = typeof body.role === 'string' && body.role.trim() ? body.role.trim() : 'Контакт'

    if (!contactId) {
      return NextResponse.json({ error: 'contactId is required' }, { status: 400 })
    }

    if(!await canUseContact(session,contactId))return NextResponse.json({error:'Not found'},{status:404})
    // Контактное лицо сделки — только физлицо (юрлицо контактным быть не может).
    const contact = await prisma.contact.findUnique({
      where: { id: contactId },
      select: { id: true, type: true, deletedAt: true },
    })
    if (!contact || contact.deletedAt) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'Контакт не найден или удалён' },
        { status: 400 }
      )
    }
    if (contact.type !== 'person') {
      return NextResponse.json(
        { error: 'Validation failed', message: 'Контактное лицо сделки может быть только физлицом' },
        { status: 400 }
      )
    }

    await dealContacts.add(id, contactId, role)
    const items = await dealContacts.listByDeal(id)
    return NextResponse.json({ data: items }, { status: 201 })
  } catch (error) {
    console.error('Failed to add deal contact:', error)
    const message = error instanceof Error ? error.message : 'Unknown error'
    // Валидационные ошибки → 400
    const status = message.includes('обязатель') || message.includes('не является') || message.includes('не найден')
      ? 400
      : 500
    return NextResponse.json({ error: 'Failed to add deal contact', message }, { status })
  }
}

export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  try {
    const {actor:session,denied}=await crmActor();if(denied)return denied

    const { id } = await params
    const deal = await deals.findUnique(id)
    if(!deal||(!isAdminOrDirector(session)&&deal.managerId!==session.id))return NextResponse.json({error:'Not found'},{status:404})

    const { searchParams } = new URL(request.url)
    const contactId = searchParams.get('contactId')
    const role = searchParams.get('role')

    if (!contactId) {
      return NextResponse.json({ error: 'contactId is required' }, { status: 400 })
    }

    const result = await unlinkContactFromDeal(
      id,
      contactId,
      role || undefined,
    )

    return NextResponse.json({ data: { deleted: result.count } })
  } catch (error) {
    console.error('Failed to remove deal contact:', error)
    return NextResponse.json(
      { error: 'Failed to remove deal contact', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
