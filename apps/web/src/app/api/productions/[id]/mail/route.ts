import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/prisma'
import { randomUUID } from 'node:crypto'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'
import { NextResponse } from 'next/server'
import { productionError, AccessError, objectBody } from '@/lib/db/production-lifecycle'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { productionActionScope } from '@/lib/auth/production-actions'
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
    const data=await prisma.$transaction(async extended=>{
    const tx=extended as unknown as Prisma.TransactionClient
    await getMailProduction(id, actor,false,tx)
    const canTriage = (productionActionScope(actor.roleCodes,'mail')==='all')
    const [messages, unmatched] = await Promise.all([
      listProductionMail(id,actor,tx), canTriage ? listProductionMail(null,actor,tx) : [],
    ])
    return {messages,unmatched}
    },{isolationLevel:'RepeatableRead'})
    return NextResponse.json({ data })
  } catch (error) {
    return productionError(error, 'load production mail')
  }
}

export async function POST(request: Request, { params }: Params) {
  try {
    const actor = await getSession()
    const denied = requireSectionWrite(actor, 'projects')
    if (denied) return denied
    if (!actor) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const { id } = await params
    if(productionActionScope(actor.roleCodes,'mail')==='none')throw new AccessError(403)
    const raw = await request.json().catch(() => null)
    const keys = raw?.action==='send'?['action','note','requestId']:raw?.action==='attach'?['action','mailId']:raw?.action==='confirm-date'?['action','date']:['action']
    objectBody(raw,keys)
    const input = raw
    const production = await getMailProduction(id, actor, true)

    switch (input?.action) {
      case 'send': {
        await requireOrderKickoff(production.projectId)
        const addressTo = production.Counterparty?.email?.trim()
        if (!addressTo || !isProductionEmail(addressTo) || production.Counterparty?.deletedAt) {
          throw new ValidationError('Укажите действующий email партнёра в карточке контрагента.')
        }
        const addressFrom = productionMailAddress()
        if(input.note!==undefined&&typeof input.note!=='string')throw new ValidationError('Некорректное сообщение.')
        if(input.requestId!==undefined&&(typeof input.requestId!=='string'||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(input.requestId)))throw new ValidationError('Некорректный ключ запроса.')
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
          await createOutgoingMail(message, actor, production.updatedAt)
        } catch (error) {
          if (typeof error === 'object' && error && 'code' in error && error.code === 'P2002') {
            const existing = await findOutgoingMail(mailId, id, actor.id)
            if (existing) return NextResponse.json({ data: existing })
          }
          throw error
        }
        try {
          await sendProductionMail(message)
        } catch (error) {
          const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : 'unknown'
          console.error('Production mail delivery failed', { mailId, code })
          await finishOutgoingMail(mailId, actor.id, 'failed', 'Почтовый сервер не подтвердил отправку. Перед повтором проверьте отправленные письма.')
          return NextResponse.json({ error: 'Mail delivery failed', message: 'Почтовый сервер не подтвердил отправку.' }, { status: 502 })
        }
        const sent = await finishOutgoingMail(mailId, actor.id, 'sent')
        await syncDealWorkflowAfterChange({ projectId: production.projectId }, actor.id)
        return NextResponse.json({ data: sent }, { status: 201 })
      }
      case 'sync':
        return NextResponse.json({ data: await syncProductionMailbox(actor.id,id) })
      case 'attach':
        if (!(productionActionScope(actor.roleCodes,'mail')==='all')) {
          return NextResponse.json({ error: 'Forbidden', message: 'Входящие без наряда распределяет снабженец или руководитель.' }, { status: 403 })
        }
        if (typeof input.mailId !== 'string') throw new ValidationError('Выберите письмо.')
        await attachIncomingMail(input.mailId, id, actor)
        return NextResponse.json({ data: { attached: true } })
      case 'confirm-date': {
        await confirmProductionMailDate(id, input.date, actor)
        return NextResponse.json({ data: { confirmed: true } })
      }
      default:
        throw new ValidationError('Выберите действие с перепиской.')
    }
  } catch (error) {
    return productionError(error, 'update production mail')
  }
}
