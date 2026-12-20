import { NextRequest, NextResponse } from 'next/server'
import { taskTemplates } from '@/lib/db/task-templates'
import { getSession } from '@/lib/auth/session'
import { isAdminOrDirector } from '@/lib/auth/permissions'

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401})
    if (!isAdminOrDirector(session)) return NextResponse.json({error:'Forbidden'},{status:403})
    const body = await request.json()
    if (!body || typeof body.templateId !== 'string' || !body.templateId.trim()) return NextResponse.json({error:'Invalid templateId'},{status:400})
    if (!Array.isArray(body.plannedDates) || body.plannedDates.some((d: unknown)=>typeof d !== 'string')) return NextResponse.json({error:'Invalid plannedDates'},{status:400})
    const created = await taskTemplates.importOccurrences(body.templateId,body.plannedDates.map((d:string)=>new Date(d)))
    return NextResponse.json({created})
  } catch (error: any) {
    if (error.statusCode) return NextResponse.json({error:'Validation failed',message:error.message},{status:error.statusCode})
    if (error instanceof SyntaxError) return NextResponse.json({error:'Invalid JSON'},{status:400})
    console.error('Template import failed',error)
    return NextResponse.json({error:'Template import failed'},{status:500})
  }
}
