import type {Prisma} from '@prisma/client';
import {ConflictError,NotFoundError} from './errors';
/** Acquire only the row lock; callers must authorize before checking status. */
export async function lockProjectRow(tx:Prisma.TransactionClient,projectId:string){
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId} AND "deletedAt" IS NULL FOR UPDATE`;
}
/** Check order business status after authorization/locking. */
export async function assertOpenOrder(tx:Prisma.TransactionClient,projectId:string){
 const project=await tx.project.findFirst({where:{id:projectId,deletedAt:null},select:{status:true}});
 if(!project)throw new NotFoundError('Заказ не найден.');
 if(project.status==='completed')throw new ConflictError('Заказ уже закрыт.');
}
/** Serialize operational writes against order completion. Callers with
 * financial effects acquire the shared financial writer lock first. */
export async function lockOpenOrder(tx:Prisma.TransactionClient,projectId:string){
 await lockProjectRow(tx,projectId);
 await assertOpenOrder(tx,projectId);
}
