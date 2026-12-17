import {NextRequest,NextResponse} from 'next/server'
import {deliveries,type DeliveryCreateInput} from '@/lib/db/deliveries'
import {logisticsActor,logisticsProject,logisticsError,deliveryFields} from '@/lib/db/logistics-access'
import {canViewAllProjects} from '@/lib/auth/roles'
import {ValidationError} from '@/lib/db/errors'
import {prisma} from '@/lib/db/prisma'
export async function GET(request:NextRequest){
 try{const actor=await logisticsActor('procurement');const sp=request.nextUrl.searchParams;const projectId=sp.get('projectId')??undefined;if(projectId)await logisticsProject(projectId,actor,'read');const data=await deliveries.findMany({projectId,supplierId:sp.get('supplierId')??undefined,status:sp.get('status')??undefined,managerId:canViewAllProjects(actor.roleCodes)?undefined:actor.id});return NextResponse.json({data,count:data.length})}catch(e){return logisticsError(e,'list deliveries')}
}
export async function POST(request:NextRequest){
 try{const actor=await logisticsActor('procurement');const {body,fields}=deliveryFields(await request.json().catch(()=>null),true);if(typeof body.projectId!=='string'||typeof body.supplierId!=='string'||!body.projectId||!body.supplierId)throw new ValidationError('Укажите заказ и поставщика.');await logisticsProject(body.projectId,actor,'create');if(body.invoiceId!=null){if(typeof body.invoiceId!=='string')throw new ValidationError('Некорректный счёт.');const invoice=await prisma.invoice.findUnique({where:{id:body.invoiceId},select:{projectId:true,supplierId:true}});if(!invoice||invoice.projectId!==body.projectId||invoice.supplierId!==body.supplierId)throw new ValidationError('Счёт не соответствует доставке.')}const data={...fields,projectId:body.projectId,supplierId:body.supplierId,invoiceId:body.invoiceId??undefined} as DeliveryCreateInput;return NextResponse.json({data:await deliveries.create(data,actor)},{status:201})}catch(e){return logisticsError(e,'create delivery')}
}
