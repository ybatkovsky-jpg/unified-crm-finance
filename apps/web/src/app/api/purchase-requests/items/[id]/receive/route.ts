import { purchaseAccess,purchaseAccessResponse } from '@/lib/auth/purchase-access'
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { receivePurchaseItemPartial, ReceiptForbiddenError } from '@/lib/db/purchase-receipt'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function PATCH(request: NextRequest, { params }: { params: Promise<{id:string}> }) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401})
    const {id} = await params
    await purchaseAccess(id,'item',true)
    if (!id) return NextResponse.json({error:'Validation failed',message:'id is required'},{status:400})
    const key=request.headers.get('idempotency-key')
    if(!key)return NextResponse.json({error:'Validation failed',message:'Требуется заголовок Idempotency-Key.'},{status:400})
    let body:any
    try{body=await request.json()}catch{return NextResponse.json({error:'Validation failed',message:'Укажите количество и фактическую стоимость партии.'},{status:400})}
    if(!body||typeof body.quantityMicros!=='string'||!/^[1-9][0-9]*$/.test(body.quantityMicros)||typeof body.valueKopecks!=='string'||!/^(0|[1-9][0-9]*)$/.test(body.valueKopecks))return NextResponse.json({error:'Validation failed',message:'Количество и фактическая стоимость обязательны (строковые BigInt micros/kopecks).'},{status:400})
    if(body.businessDate!==undefined&&(typeof body.businessDate!=='string'||Number.isNaN(Date.parse(body.businessDate))))return NextResponse.json({error:'Validation failed',message:'Некорректная бизнес-дата приёмки.'},{status:400})
    if(body.sourceDocumentRef!==undefined&&(typeof body.sourceDocumentRef!=='string'||body.sourceDocumentRef.length>1000))return NextResponse.json({error:'Validation failed',message:'Некорректная ссылка на документ.'},{status:400})
    const result=await receivePurchaseItemPartial(id,{requestKey:key,quantityMicros:BigInt(body.quantityMicros),valueKopecks:BigInt(body.valueKopecks),businessDate:body.businessDate?new Date(body.businessDate):undefined,sourceDocumentRef:body.sourceDocumentRef},session)
    return NextResponse.json({data:result})
  } catch(error) {
    const access=purchaseAccessResponse(error);if(access)return access
    if(error instanceof ReceiptForbiddenError) return NextResponse.json({error:'Forbidden'},{status:403})
    return mapErrorToResponse(error,'receive purchase item')
  }
}
