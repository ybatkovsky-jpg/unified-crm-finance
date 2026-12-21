import salesDraftV2 from '@/lib/learning/sales-draft-v2.json'
import salesDraft from '@/lib/learning/sales-draft.json'
import { NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector, requireSectionAccess, requireSectionWrite } from '@/lib/auth/permissions'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { lockUserAdministration, hasLiveLeadership } from '@/lib/auth/user-mutation'
import { prisma } from '@/lib/db/prisma'
import { assignFunctionProgram } from '@/lib/db/learning'
import { acknowledge, assignPublishedPrograms, bulkAssign, learningOverview, previewPublication, publishProgram, saveAnswers, saveProgram, startAttempt, retireProgram, acknowledgeRetirement } from '@/lib/db/learning'

export async function GET() {
  const session = await getSession()
  const denied = requireSectionAccess(session, 'learning')
  if (denied) return denied
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  try {
    return NextResponse.json(await learningOverview(session.id, session.roleCodes, isAdminOrDirector(session)))
  } catch (error) {
    return mapErrorToResponse(error, 'read learning')
  }
}

export async function POST(request: Request) {
  const session = await getSession()
  const denied = requireSectionWrite(session, 'learning')
  if (denied) return denied
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Некорректный запрос' }, { status: 400 })
  try {
    if(body.action==='retire'&&typeof body.id==='string'){
      if(!isAdminOrDirector(session))return NextResponse.json({error:'Недостаточно прав'},{status:403})
      await retireProgram(body.id,session.id,body.reason)
      return NextResponse.json({ok:true})
    }
    if(body.action==='acknowledge-retirement'&&typeof body.id==='string'){
      await acknowledgeRetirement(body.id,session.id)
      return NextResponse.json({ok:true})
    }
    if (['create', 'sales-draft', 'sales-draft-v2', 'preview-publication', 'publish', 'assign', 'preview-bulk-assign', 'assign-bulk', 'preview-function', 'assign-function'].includes(body.action)) {
      if (!isAdminOrDirector(session)) return NextResponse.json({ error: 'Недостаточно прав' }, { status: 403 })
      const byFunction = body.action === 'preview-function' || body.action === 'assign-function'
      if (byFunction) {
        const deniedOrg = requireSectionWrite(session, 'org')
        if (deniedOrg) return deniedOrg
        if (![body.functionId, body.id].every(id => typeof id === 'string' && id.trim() && id.length <= 200))
          return NextResponse.json({ error: 'Validation failed', message: 'Выберите функцию и программу' }, { status: 400 })
      }
      return await prisma.$transaction(async extended => {
        const tx = extended as unknown as Prisma.TransactionClient
        await lockUserAdministration(tx)
        if (!await hasLiveLeadership(tx, session.id)) return NextResponse.json({ error: 'Недостаточно прав' }, { status: 403 })
        if (byFunction) return NextResponse.json(await assignFunctionProgram(tx, session.id, body.functionId,
          body.id, body.action === 'preview-function', body.expected))
        if (body.action === 'sales-draft') return NextResponse.json(await saveProgram(tx, salesDraft, session.id), { status: 201 })
        if (body.action === 'sales-draft-v2') return NextResponse.json(await saveProgram(tx, salesDraftV2, session.id), { status: 201 })
        if (body.action === 'create') return NextResponse.json(await saveProgram(tx, body.program, session.id), { status: 201 })
        if (body.action === 'preview-publication' && typeof body.id === 'string') return NextResponse.json({ count: await previewPublication(tx, body.id) })
        if (body.action === 'publish' && typeof body.id === 'string') {
          if (body.expectedCount !== undefined && (!Number.isInteger(body.expectedCount) || body.expectedCount < 0)) return NextResponse.json({ error: 'Некорректное количество' }, { status: 400 })
          return NextResponse.json({ count: await publishProgram(tx, body.id, session.id, body.expectedCount) })
        }
        if (body.action === 'preview-bulk-assign' || body.action === 'assign-bulk') {
          return NextResponse.json(await bulkAssign(tx, body.userIds, session.id, body.action === 'preview-bulk-assign'))
        }
        if (body.action === 'assign' && typeof body.userId === 'string') {
          const count = await assignPublishedPrograms(tx, body.userId, session.id)
          return NextResponse.json({ count })
        }
        return NextResponse.json({ error: 'Некорректное действие' }, { status: 400 })
      }, { timeout: 60000 })
    }
    if (typeof body.id === 'string') {
      if (body.action === 'acknowledge' && typeof body.materialId === 'string') {
        await acknowledge(body.id, session.id, body.materialId)
        return NextResponse.json({ ok: true })
      }
      if (body.action === 'start') return NextResponse.json(await startAttempt(body.id, session.id))
      if (['save', 'submit'].includes(body.action) && typeof body.attemptId === 'string') {
        return NextResponse.json(await saveAnswers(body.id, session.id, body.attemptId, body.answers, body.action === 'submit'))
      }
    }
    return NextResponse.json({ error: 'Некорректное действие' }, { status: 400 })
  } catch (error) {
    return mapErrorToResponse(error, 'update learning')
  }
}
