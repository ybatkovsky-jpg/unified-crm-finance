import type {Prisma} from '@prisma/client';
import {ConflictError,NotFoundError} from './errors';
/** Serialize operational writes against order completion. Callers with
 * financial effects acquire the shared financial writer lock first. */
export async function lockOpenOrder(tx:Prisma.TransactionClient,projectId:string){
 await tx.$queryRaw`SELECT id FROM "Project" WHERE id=${projectId} AND "deletedAt" IS NULL FOR UPDATE`;
 const project=await tx.project.findFirst({where:{id:projectId,deletedAt:null},select:{status:true}});
 if(!project)throw new NotFoundError('Заказ не найден.');
 if(project.status==='completed')throw new ConflictError('Заказ уже закрыт.');
}
