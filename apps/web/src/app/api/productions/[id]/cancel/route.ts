import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { productionActor, productionError } from '@/lib/db/production-lifecycle'
import { canCancelProduction, parseProductionCancellationCommand, ProductionCancellationError } from '@/lib/db/production-cancellation-policy'
import { cancelProduction } from '@/lib/db/production-cancellation'
import { productionCancellationDependencies } from '@/lib/db/production-cancellation-adapter'

export async function POST(request: NextRequest, {params}: {params: Promise<{id:string}>}) {
  try {
    const actor = productionActor(await getSession())
    if (!canCancelProduction(actor.roleCodes)) throw new ProductionCancellationError(403,'Отменять наряды могут только администратор и директор.')
    const expectedActor = request.headers.get('X-Production-Actor')
    if (expectedActor !== null && expectedActor !== actor.id) throw new ProductionCancellationError(409,'Пользователь изменился. Обновите страницу.')
    const {id} = await params
    const command = parseProductionCancellationCommand(await request.json().catch(()=>null))
    const result = await cancelProduction({productionId:id,actorId:actor.id,command},productionCancellationDependencies)
    return NextResponse.json(result,{status:200,headers:{'Cache-Control':'no-store'}})
  } catch(error) {
    if (error instanceof ProductionCancellationError) {
      const names = {400:'Validation failed',403:'Forbidden',404:'Not found',409:'Conflict'}
      return NextResponse.json({error:names[error.statusCode],message:error.message},{status:error.statusCode,headers:{'Cache-Control':'no-store'}})
    }
    return productionError(error,'cancel production')
  }
}
