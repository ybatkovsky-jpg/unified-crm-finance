import {NextRequest} from 'next/server'
import {orderResponse} from '@/lib/api/order-conversion'
export async function POST(request:NextRequest,{params}:{params:Promise<{id:string}>}){
  return orderResponse(request,'create-project',(await params).id)
}
