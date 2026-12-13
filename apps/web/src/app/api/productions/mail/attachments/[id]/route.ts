import { NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { getMailProduction, getProductionMailAttachment } from '@/lib/db/production-mail'
import { NotFoundError } from '@/lib/db/errors'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await getSession()
    if (!actor) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 })
    const { id } = await params
    const attachment = await getProductionMailAttachment(id)
    if (!attachment?.Mail.productionId) throw new NotFoundError('Вложение не найдено.')
    await getMailProduction(attachment.Mail.productionId, actor)
    const filename = encodeURIComponent(attachment.name).replace(/['()*]/g, (char) => '%' + char.charCodeAt(0).toString(16))
    return new Response(Uint8Array.from(attachment.content), {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename*=UTF-8''${filename}`,
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  } catch (error) {
    return mapErrorToResponse(error, 'load production attachment')
  }
}
