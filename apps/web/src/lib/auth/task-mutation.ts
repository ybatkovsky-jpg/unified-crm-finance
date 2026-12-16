import {NextResponse} from 'next/server'
import type {SessionUser} from './session'
import {canEditTask,validateTaskAssignment} from './task-scope'
import type {TaskAuthorization} from '@/lib/db/tasks'
import {budgetId} from '@/lib/db/budget-validation'
import {mapErrorToResponse} from '@/lib/api/error-mapping'
export function taskAuthorization(actor:SessionUser,assigneeId:unknown):TaskAuthorization{
 return async(task,tx)=>{
  if(!canEditTask(actor,task))throw NextResponse.json({error:'Forbidden'},{status:403})
  if(assigneeId!==undefined&&assigneeId!==task.assigneeId){
   if(assigneeId!==null&&!budgetId(assigneeId))throw NextResponse.json({error:'Validation failed'},{status:400})
   const denied=await validateTaskAssignment(actor,task,assigneeId as string|null,tx)
   if(denied)throw denied
  }
 }
}
export function taskMutationError(error:unknown,action:string){
 if(error instanceof NextResponse)return error
 return mapErrorToResponse(error,action)
}
