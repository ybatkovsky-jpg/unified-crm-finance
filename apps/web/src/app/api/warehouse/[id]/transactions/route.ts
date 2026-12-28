/**
 * Warehouse Transactions API (S06)
 *
 * - POST /api/warehouse/[id]/transactions  body: { type, quantity, bomItemId?, notes? }
 *   Apply a stock transaction (in/out/reserve/release) atomically.
 */

import { NextRequest, NextResponse } from 'next/server'
import { warehouse } from '../../../../../lib/db/warehouse'
import type { TransactionInput } from '../../../../../lib/db/warehouse'
import { getSession } from '@/lib/auth/session'
import { requireSectionWrite } from '@/lib/auth/permissions'
import { freshProductionActor, AccessError, productionError, lockProductionRow } from '@/lib/db/production-lifecycle'
import { productionActionScope } from '@/lib/auth/production-actions'
import { canWriteBom } from '@/lib/auth/roles'
import { lockBomRows } from '@/lib/db/bom-guard'
import { lockProjectRow } from '@/lib/db/project-open'
import { NotFoundError } from '@/lib/db/errors'
import { BomAccessError } from '@/lib/db/bom-guard'

interface RouteParams {
  params: Promise<{ id: string }>
}

export async function POST(request: NextRequest, { params }: RouteParams): Promise<NextResponse> {
  try {
    const session = await getSession()
    const denied = requireSectionWrite(session, 'procurement')
    if (denied) return denied
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    if (!id) {
      return NextResponse.json({ error: 'Validation failed', message: 'id is required' }, { status: 400 })
    }
    const body = await request.json().catch(()=>null)
    if(!body||typeof body!=='object'||Array.isArray(body)||Object.keys(body).some(k=>!['type','quantity','bomItemId','productionId','notes','idempotencyKey'].includes(k)))return NextResponse.json({error:'Validation failed',message:'Неизвестное поле или некорректный запрос.'},{status:400})
    const headerKey=request.headers.get('idempotency-key')
    if(body.idempotencyKey!==undefined&&(typeof body.idempotencyKey!=='string'||(headerKey!==null&&headerKey!==body.idempotencyKey)))return NextResponse.json({error:'Validation failed',message:'Некорректный или противоречивый ключ идемпотентности.'},{status:400})
    if (typeof body.type !== 'string' || typeof body.quantity !== 'number' || !Number.isFinite(body.quantity)) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'type and quantity are required' },
        { status: 400 }
      )
    }
    const elevated = session.roleCodes.some(role => ['admin', 'director', 'supply', 'storekeeper', 'technologist'].includes(role))
    if (session.roleCodes.includes('accountant') && !elevated) return NextResponse.json({ error: 'Forbidden', message: 'Бухгалтер имеет доступ к складским остаткам только на чтение.' }, { status: 403 })
    if (!elevated && session.roleCodes.includes('manager_designer')) {
      if (body.type !== 'out' || typeof body.bomItemId !== 'string') return NextResponse.json({ error: 'Forbidden', message: 'Менеджер может списывать материалы только по спецификации доступного проекта.' }, { status: 403 })
    }
    const rawKey = typeof body.idempotencyKey === 'string' ? body.idempotencyKey : request.headers.get('idempotency-key') ?? undefined
    if (!rawKey) return NextResponse.json({ error: 'Validation failed', message: 'idempotencyKey is required.' }, { status: 400 })
    if (!/^[A-Za-z0-9_-]{16,128}$/.test(rawKey)) return NextResponse.json({ error: 'Validation failed', message: 'Некорректный ключ идемпотентности.' }, { status: 400 })
    if (body.notes !== undefined && typeof body.notes !== 'string') return NextResponse.json({ error: 'Validation failed', message: 'notes must be a string.' }, { status: 400 })
    if (body.bomItemId !== undefined && body.bomItemId !== null && typeof body.bomItemId !== 'string') return NextResponse.json({ error: 'Validation failed', message: 'bomItemId must be a string.' }, { status: 400 })
    if(body.productionId!==undefined&&(typeof body.productionId!=='string'||!body.productionId||body.type!=='out'||typeof body.bomItemId!=='string'))
      return NextResponse.json({error:'Validation failed',message:'Наряд допустим только при списании по спецификации.'},{status:400})
    const input: TransactionInput = {
      type: body.type,
      quantity: body.quantity,
      bomItemId: body.bomItemId,
      productionId: body.productionId,
      notes: body.notes,
    }
    let live=session
    const result = await warehouse.applyTransaction(id, input, undefined, undefined, undefined, undefined, { actorId: session.id, idempotencyKey: rawKey,
      authorizeSession: async tx => {
        live = await freshProductionActor(tx,session.id)
        const denied = requireSectionWrite(live,'procurement')
        if(denied)throw new AccessError(denied.status)
        const elevated=live.roleCodes.some(role=>['admin','director','supply','storekeeper','technologist'].includes(role))
        if(input.productionId){
          if(productionActionScope(live.roleCodes,'issue')==='none')throw new AccessError(403)
        }else if(!elevated&&(!live.roleCodes.includes('manager_designer')||input.type!=='out'||!input.bomItemId))throw new AccessError(403)
      },
      authorizeObject: async tx => {
        if(!input.bomItemId||!['out','reserve','release'].includes(input.type))return
        const part=await tx.bOMItem.findUnique({where:{id:input.bomItemId},select:{bomId:true,BOM:{select:{projectId:true}}}})
        if(!part)throw new NotFoundError('Строка спецификации не найдена.')
        if(input.productionId)await lockProductionRow(tx,input.productionId)
        await lockBomRows(tx,part.bomId)
        await lockProjectRow(tx,part.BOM.projectId)
        const current=await tx.bOMItem.findUnique({where:{id:input.bomItemId},select:{bomId:true,BOM:{select:{projectId:true}}}})
        const project=await tx.project.findFirst({where:{id:part.BOM.projectId,deletedAt:null},select:{managerId:true}})
        if(!project||current?.bomId!==part.bomId||current.BOM.projectId!==part.BOM.projectId)throw new NotFoundError('Строка спецификации не найдена.')
        if(input.productionId){
          const p=await tx.production.findFirst({where:{id:input.productionId,projectId:part.BOM.projectId,deletedAt:null},select:{id:true}})
          if(!p)throw new NotFoundError('Наряд не найден.')
        }else if(!canWriteBom(live.roleCodes,project.managerId===live.id))throw new NotFoundError('Строка спецификации не найдена.')
      }
    })
    return NextResponse.json({ data: result.transaction, item: result.item }, { status: 201 })
  } catch (error) {
    if(error instanceof AccessError)return productionError(error,'warehouse transaction')
    if(error instanceof BomAccessError)return NextResponse.json(await error.response.json(),{status:error.response.status})
    if ((error as {statusCode?:number})?.statusCode===409) return NextResponse.json({error:'Conflict',message:error instanceof Error?error.message:'Операция запрещена'},{status:409})
    const status = (error as { statusCode?: number }).statusCode
    const message = error instanceof Error ? error.message : 'Unknown error'
    if (status === 400 || status === 404) {
      return NextResponse.json(
        { error: status === 404 ? 'Not found' : 'Validation failed', message },
        { status }
      )
    }
    console.error('Failed to apply warehouse transaction:', error)
    return NextResponse.json({ error: 'Failed to apply transaction', message }, { status: 500 })
  }
}
