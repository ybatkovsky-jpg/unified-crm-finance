import type {Task,Prisma} from '@prisma/client'
import {randomUUID} from 'node:crypto'

// Explicit allowlist: no request bodies, credentials or related user objects.
export function taskSnapshot(t:Task){
 return {id:t.id,title:t.title,description:t.description,type:t.type,status:t.status,priority:t.priority,
 assigneeId:t.assigneeId,dueDate:t.dueDate?.toISOString()??null,plannedDate:t.plannedDate?.toISOString()??null,
 projectId:t.projectId,dealId:t.dealId,contactId:t.contactId,failedReason:t.failedReason,
 parentTaskId:t.parentTaskId,originalTaskId:t.originalTaskId,templateId:t.templateId,orgFunctionId:t.orgFunctionId,
 completedAt:t.completedAt?.toISOString()??null,deletedAt:t.deletedAt?.toISOString()??null}
}
export async function auditTask(tx:Prisma.TransactionClient,actorId:string|undefined,action:string,before:Task|null,after:Task,successor?:Task,reason?:string){
 // Internal/system callers have no user action to attribute. Never infer actor from createdBy.
 if(!actorId)return
 const b=before?taskSnapshot(before):null,a=taskSnapshot(after)
 if(!successor&&JSON.stringify(b)===JSON.stringify(a))return
 await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'task',entityId:after.id,action,
 changes:{before:b,after:a,...(successor?{successor:taskSnapshot(successor)}:{})},
 ...(successor||reason!==undefined?{metadata:{successorId:successor?.id??null,reason:reason??null}}:{})}})
}
