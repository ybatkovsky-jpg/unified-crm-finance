/**
 * Single Deal Attachment API.
 *
 * GET    /api/deals/[id]/attachments/[attachmentId] — метаданные файла + ссылка на скачивание
 * PATCH  /api/deals/[id]/attachments/[attachmentId] — переименовать / сменить вид документа
 * DELETE /api/deals/[id]/attachments/[attachmentId] — удалить вложение и файл
 */

import { NextRequest, NextResponse } from 'next/server'
import type { SessionUser } from '@/lib/auth/session'
import { crmActor, dealScope } from '@/lib/auth/crm-scope'
import { prisma } from '@/lib/db/prisma'
import { dealAttachments, toDealAttachmentDto } from '@/lib/db/deal-attachments'
import { deleteFile as deleteFromStorage, getPresignedUrl } from '@/lib/storage/s3'
import { isDealAttachmentKind, normalizeDealAttachmentName } from '@/lib/deal-attachments'

interface RouteParams {
  params: Promise<{ id: string; attachmentId: string }>
}

async function findAccessibleDeal(dealId: string, session: SessionUser) {
  const deal = await prisma.deal.findFirst({
    where: { id: dealId, ...dealScope(session) },
    select: { id: true },
  })
  if (!deal) return { error: NextResponse.json({ error: 'Not found', message: 'Сделка не найдена.' }, { status: 404 }) }
  return { deal }
}

export async function GET(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const { actor: session, denied } = await crmActor()
    if (denied) return denied

    const { id, attachmentId } = await params
    const access = await findAccessibleDeal(id, session)
    if (access.error) return access.error

    const attachment = await dealAttachments.findById(id, attachmentId)
    if (!attachment) {
      return NextResponse.json({ error: 'Not found', message: 'Вложение не найдено.' }, { status: 404 })
    }

    try {
      const downloadUrl = await getPresignedUrl(attachment.File.storageKey, 3600)
      return NextResponse.json({
        data: { file: attachment.File, downloadUrl, expiresIn: 3600 },
      })
    } catch (urlError) {
      console.error('Failed to generate deal attachment URL:', urlError)
      return NextResponse.json(
        { error: 'Failed to generate download URL', message: 'Хранилище файлов недоступно.' },
        { status: 503 }
      )
    }
  } catch (error) {
    console.error('Failed to fetch deal attachment:', error)
    return NextResponse.json(
      { error: 'Failed to fetch deal attachment', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function PATCH(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const { actor: session, denied } = await crmActor()
    if (denied) return denied

    const { id, attachmentId } = await params
    const access = await findAccessibleDeal(id, session)
    if (access.error) return access.error

    const existing = await dealAttachments.findById(id, attachmentId)
    if (!existing) {
      return NextResponse.json({ error: 'Not found', message: 'Вложение не найдено.' }, { status: 404 })
    }

    const body = await request.json().catch(() => ({}))
    const data: { kind?: string; name?: string } = {}
    if (body.kind !== undefined) {
      if (!isDealAttachmentKind(body.kind)) {
        return NextResponse.json({ error: 'Validation failed', message: 'Неизвестный вид документа.' }, { status: 400 })
      }
      data.kind = body.kind
    }
    if (body.name !== undefined) {
      data.name = normalizeDealAttachmentName(body.name, existing.name)
    }
    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: 'Validation failed', message: 'Нечего изменять.' }, { status: 400 })
    }

    const updated = await dealAttachments.update(attachmentId, data)
    return NextResponse.json({ data: toDealAttachmentDto(updated) })
  } catch (error) {
    console.error('Failed to update deal attachment:', error)
    return NextResponse.json(
      { error: 'Failed to update deal attachment', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function DELETE(_request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const { actor: session, denied } = await crmActor()
    if (denied) return denied

    const { id, attachmentId } = await params
    const access = await findAccessibleDeal(id, session)
    if (access.error) return access.error

    const existing = await dealAttachments.findById(id, attachmentId)
    if (!existing) {
      return NextResponse.json({ error: 'Not found', message: 'Вложение не найдено.' }, { status: 404 })
    }

    let storageKey: string | null = null
    try {
      storageKey = (await dealAttachments.removeWithFile(attachmentId)).storageKey
    } catch (deleteError) {
      if (deleteError instanceof Error && deleteError.message.includes('not found')) {
        return NextResponse.json({ error: 'Not found', message: 'Вложение не найдено.' }, { status: 404 })
      }
      throw deleteError
    }

    try {
      await deleteFromStorage(storageKey)
    } catch (storageError) {
      // Запись уже удалена — файл мог остаться в хранилище. Не блокируем ответ.
      console.error('Failed to remove deal attachment file from storage:', storageError)
    }

    return NextResponse.json({ data: { id: attachmentId } })
  } catch (error) {
    console.error('Failed to delete deal attachment:', error)
    return NextResponse.json(
      { error: 'Failed to delete deal attachment', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
