import { randomUUID } from 'node:crypto'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { NextResponse } from 'next/server'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { canManageProduction } from '@/lib/auth/roles'
import { getSession } from '@/lib/auth/session'
import { ValidationError } from '@/lib/db/errors'
import { requireOrderKickoff } from '@/lib/db/order-kickoff'
import {
  attachIncomingMail, confirmProductionMailDate, createOutgoingMail,
  findOutgoingMail, finishOutgoingMail, getMailProduction, listProductionMail,
} from '@/lib/db/production-mail'
import { isProductionEmail, productionMailAddress, sendProductionMail, syncProductionMailbox } from '@/lib/email/production-mailbox'

type Params = { params: Promise<{ id: string }> }

export async function GET(_request: Request, { params }: Params) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const { id } = await params
    await getMailProduction(id, actor)
    const canTriage = canManageProduction(actor.roleCodes, false)
    const [messages, unmatched] = await Promise.all([
      listProductionMail(id), canTriage ? listProductionMail(null) : [],
    ])
    return NextResponse.json({ data: { messages, unmatched } })
  } catch (error) {
    return mapErrorToResponse(error, 'load production mail')
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const actor = await getSession()
    const denied = requireSectionWrite(actor, 'projects')
    if (denied) return denied
    if (!actor) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const { id } = await params
    const production = await getMailProduction(id, actor, true)
    const input = await request.json().catch(() => null)

    switch (input?.action) {
      case 'send': {
        await requireOrderKickoff(production.projectId)
        const addressTo = production.Counterparty?.email?.trim()
        if (!addressTo || !isProductionEmail(addressTo) || production.Counterparty?.deletedAt) {
          throw new ValidationError('Укажите действующий email партнёра в карточке контрагента.')
        }
        const addressFrom = productionMailAddress()
        const note = typeof input.note === 'string' ? input.note.trim() : ''
        if (note.length > 5000) throw new ValidationError('Сообщение должно содержать не более 5000 символов.')
        const order = production.Project.externalNumber ?? production.Project.name
        const title = production.title ?? production.type ?? 'Изготовление'
        const subject = `Наряд ${order} · ${title}`.replace(/[\r\n]/g, ' ').slice(0, 250)
        const body = [
          `Производственный наряд по заказу ${order}.`,
          `Работы: ${title}.`,
          production.materialMode === 'partner_materials' ? 'Материалы партнёра.' : 'Материалы заказчика.',
          production.plannedEndDate ? `Желаемый срок: ${production.plannedEndDate.toLocaleDateString('ru-RU', { timeZone: 'UTC' })}.` : '',
          production.notes ?? '', note, 'Пожалуйста, подтвердите получение наряда и сообщите срок изготовления ответным письмом.',
        ].filter(Boolean).join('\n\n')
        const mailId = typeof input.requestId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.requestId)
          ? input.requestId : randomUUID()
        const message = {
          id: mailId, productionId: id, messageId: `<${mailId}@${addressFrom.split('@')[1]}>`,
          addressFrom, addressTo, subject, body,
        }
        try {
          await createOutgoingMail(message)
        } catch (error) {
          if (typeof error === 'object' && error && 'code' in error && error.code === 'P2002') {
            const existing = await findOutgoingMail(mailId, id)
            if (existing) return NextResponse.json({ data: existing })
          }
          throw error
        }
        try {
          await sendProductionMail(message)
        } catch (error) {
          const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown'
          console.error('Production mail delivery failed', { mailId, code })
          await finishOutgoingMail(mailId, 'failed', 'Почтовый сервер не подтвердил отправку. Перед повтором проверьте отправленные письма.')
          return NextResponse.json({ error: 'Mail delivery failed', message: 'Почтовый сервер не подтвердил отправку.' }, { status: 502 })
        }
        const sent = await finishOutgoingMail(mailId, 'sent')
        await syncDealWorkflowAfterChange({ projectId: production.projectId }, actor.id)
        return NextResponse.json({ data: sent }, { status: 201 })
      }
      case 'sync':
        return NextResponse.json({ data: await syncProductionMailbox() })
      case 'attach':
        if (!canManageProduction(actor.roleCodes, false)) {
          return NextResponse.json({ error: 'Forbidden', message: 'Входящие без наряда распределяет снабженец или руководитель.' }, { status: 403 })
        }
        if (typeof input.mailId !== 'string') throw new ValidationError('Выберите письмо.')
        await attachIncomingMail(input.mailId, id)
        return NextResponse.json({ data: { attached: true } })
      case 'confirm-date': {
        const date = typeof input.date === 'string' ? new Date(input.date) : null
        if (!date || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== input.date) {
          throw new ValidationError('Укажите согласованную дату в формате ГГГГ-ММ-ДД.')
        }
        if (production.plannedStartDate && date < production.plannedStartDate) {
          throw new ValidationError('Срок готовности не может быть раньше даты начала.')
        }
        await confirmProductionMailDate(id, date)
        return NextResponse.json({ data: { confirmed: true } })
      }
      default:
        throw new ValidationError('Выберите действие с перепиской.')
    }
  } catch (error) {
    return mapErrorToResponse(error, 'update production mail')
  }
}
