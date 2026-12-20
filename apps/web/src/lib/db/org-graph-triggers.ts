import type {Prisma} from '@prisma/client'
import {launchGraphTx} from './org-graph-runtime'
export async function enqueueStageGraphRuns(tx:Prisma.TransactionClient,stageId:string,historyId:string){
 const rules=await tx.orgProcessGraphTrigger.findMany({where:{stageId,enabled:true},orderBy:{id:'asc'}})
 for(const rule of rules)await launchGraphTx(tx,rule.versionId,'stage:'+rule.id+':'+historyId,rule.actorId)
}
