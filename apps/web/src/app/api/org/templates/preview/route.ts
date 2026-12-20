/**
 * Org Template preview API — PLAT-06.
 * - POST /api/org/templates/preview → предпросмотр следующих N дат RRULE.
 *   body: { rrule, dtStart, dtEnd?, count? } → { dates: [...] }
 *
 * Используется RRULE-конструктором в UI для живого предпросмотра.
 */
import { NextRequest, NextResponse } from 'next/server'
import { previewDates } from '@/lib/org/rrule'
import { taskTemplates, validateTemplateDetails } from '@/lib/db/task-templates'
import { getSession } from '@/lib/auth/session'

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const body = await request.json()
    if (!body.rrule) {
      return NextResponse.json({ error: 'rrule is required' }, { status: 400 })
    }
    if (!body.dtStart) {
      return NextResponse.json({ error: 'dtStart is required' }, { status: 400 })
    }

    const count = body.count ?? 5
    const start = new Date(body.dtStart)
    const end = body.dtEnd == null ? null : new Date(body.dtEnd)
    if (!Number.isInteger(count) || count < 1 || count > 100 ||
        !Number.isFinite(start.getTime()) ||
        (end && (!Number.isFinite(end.getTime()) || end < start))) {
      return NextResponse.json({ error: 'Invalid preview range or count' }, { status: 400 })
    }
    validateTemplateDetails({excludedDays:body.excludedDays,startClock:body.startClock})
    let pause: {pausedAt?: Date | null; pauseHistory?: unknown} = {}
    if (body.templateId !== undefined) {
      if (typeof body.templateId !== 'string' || !body.templateId.trim()) return NextResponse.json({error:'Invalid templateId'},{status:400})
      const template = await taskTemplates.findById(body.templateId)
      if (!template || template.deletedAt) return NextResponse.json({error:'Template not found'},{status:404})
      pause = {pausedAt:template.pausedAt,pauseHistory:template.pauseHistory}
      if (!template.isActive) return NextResponse.json({dates:[]})
    }
    const dates = previewDates(body.rrule, start, count, {
      ...pause,
      dtEnd: end,
      excludedDays: body.excludedDays,
      startClock: body.startClock,
    })
    return NextResponse.json({
      dates: dates.map((d) => d.toISOString()),
    })
  } catch (error: any) {
    if (error.statusCode) {
      return NextResponse.json({ error: 'Validation failed', message: error.message }, { status: error.statusCode })
    }
    console.error('Failed to preview rrule:', error)
    return NextResponse.json({ error: 'Failed to preview rrule' }, { status: 500 })
  }
}
