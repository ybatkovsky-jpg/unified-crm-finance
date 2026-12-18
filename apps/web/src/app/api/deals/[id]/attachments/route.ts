/**
 * Deal Attachments API — «Файлы и документы» сделки.
 *
 * GET  /api/deals/[id]/attachments — список вложений сделки
 * POST /api/deals/[id]/attachments — загрузка файла (multipart: file, kind, name)
 *
 * Файл можно прикрепить с любым расширением и назвать вручную. Вид документа
 * (kind) выбирается из справочника DEAL_ATTACHMENT_KINDS. Доступ — как у
 * самой сделки: руководитель/администратор или ответственный менеджер (dealScope).
 */

import { NextRequest, NextResponse } from 'next/server'
import { randomUUID } from 'node:crypto'
import type { SessionUser } from '@/lib/auth/session'
import { crmActor, dealScope } from '@/lib/auth/crm-scope'
import { prisma } from '@/lib/db/prisma'
import { dealAttachments, toDealAttachmentDto } from '@/lib/db/deal-attachments'
import {
  deleteFile as deleteFromStorage,
  storageMode,
  uploadFile,
} from '@/lib/storage/s3'
import {
  isDealAttachmentKind,
  normalizeDealAttachmentName,
  safeDealAttachmentExtension,
  safeDealAttachmentMime,
} from '@/lib/deal-attachments'

const MAX_UPLOAD_SIZE = Number(process.env.MAX_UPLOAD_SIZE_MB || 50) * 1024 * 1024

interface RouteParams {
  params: Promise<{ id: string }>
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

    const { id } = await params
    const access = await findAccessibleDeal(id, session)
    if (access.error) return access.error

    const rows = await dealAttachments.list(id)
    return NextResponse.json({ data: rows.map(toDealAttachmentDto) })
  } catch (error) {
    console.error('Failed to list deal attachments:', error)
    return NextResponse.json(
      { error: 'Failed to fetch deal attachments', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}

export async function POST(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  let uploadedKey: string | null = null
  try {
    const { actor: session, denied } = await crmActor()
    if (denied) return denied

    const { id } = await params
    const access = await findAccessibleDeal(id, session)
    if (access.error) return access.error

    const formData = await request.formData()
    const file = formData.get('file')
    if (!file || typeof file === 'string') {
      return NextResponse.json({ error: 'Validation failed', message: 'file is required' }, { status: 400 })
    }

    const rawKind = formData.get('kind')
    if (!isDealAttachmentKind(rawKind)) {
      return NextResponse.json({ error: 'Validation failed', message: 'Укажите корректный вид документа.' }, { status: 400 })
    }

    if (file.size > MAX_UPLOAD_SIZE) {
      return NextResponse.json(
        { error: 'Validation failed', message: `Размер файла превышает ${Math.round(MAX_UPLOAD_SIZE / 1024 / 1024)} МБ.` },
        { status: 413 }
      )
    }

    const originalName = file.name || 'Файл'
    const name = normalizeDealAttachmentName(formData.get('name'), originalName)
    const mimeType = safeDealAttachmentMime(file.type)
    const storageKey = `deal/${id}/${randomUUID()}${safeDealAttachmentExtension(originalName)}`

    const bytes = Buffer.from(await file.arrayBuffer())
    try {
      await uploadFile(storageKey, bytes, mimeType)
    } catch (uploadError) {
      console.error('Deal attachment storage upload failed:', uploadError)
      return NextResponse.json(
        { error: 'Upload failed', message: uploadError instanceof Error ? uploadError.message : 'Не удалось сохранить файл.' },
        { status: 503 }
      )
    }
    uploadedKey = storageKey

    const created = await dealAttachments.createWithFile({
      dealId: id,
      kind: rawKind,
      name,
      uploadedBy: session.id,
      file: {
        fileName: originalName,
        storageKey,
        mimeType,
        size: bytes.byteLength,
        bucket: storageMode() === 's3' ? (process.env.S3_BUCKET || 'default') : 'local',
      },
    })

    return NextResponse.json({ data: toDealAttachmentDto(created) }, { status: 201 })
  } catch (error) {
    if (uploadedKey) {
      try {
        await deleteFromStorage(uploadedKey)
      } catch (cleanupError) {
        console.error('Failed to cleanup deal attachment file:', cleanupError)
      }
    }
    console.error('Failed to create deal attachment:', error)
    return NextResponse.json(
      { error: 'Failed to create deal attachment', message: error instanceof Error ? error.message : 'Unknown error' },
      { status: 500 }
    )
  }
}
