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
    if (typeof body.from !== 'string' || typeof body.to !== 'string') return NextResponse.json({error:'Invalid window'},{status:400})
    const data = await taskTemplates.forecast(body.templateId,new Date(body.from),new Date(body.to))
    return NextResponse.json({data})
  } catch (error: any) {
    if (error.statusCode) return NextResponse.json({error:'Validation failed',message:error.message},{status:error.statusCode})
    if (error instanceof SyntaxError) return NextResponse.json({error:'Invalid JSON'},{status:400})
    console.error('Template forecast failed',error)
    return NextResponse.json({error:'Template forecast failed'},{status:500})
  }
}
