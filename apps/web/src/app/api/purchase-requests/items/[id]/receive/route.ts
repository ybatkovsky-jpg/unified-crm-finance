import { purchaseAccess,purchaseAccessResponse } from '@/lib/auth/purchase-access'
import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { receivePurchaseItem, ReceiptForbiddenError } from '@/lib/db/purchase-receipt'
import { mapErrorToResponse } from '@/lib/api/error-mapping'

export async function PATCH(_request: NextRequest, { params }: { params: Promise<{id:string}> }) {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({error:'Unauthorized'},{status:401})
    const {id} = await params
    await purchaseAccess(id,'item',true)
    if (!id) return NextResponse.json({error:'Validation failed',message:'id is required'},{status:400})
    const updated = await receivePurchaseItem(id,session)
    return NextResponse.json({data:updated})
  } catch(error) {
    const access=purchaseAccessResponse(error);if(access)return access
    if(error instanceof ReceiptForbiddenError) return NextResponse.json({error:'Forbidden'},{status:403})
    return mapErrorToResponse(error,'receive purchase item')
  }
}
