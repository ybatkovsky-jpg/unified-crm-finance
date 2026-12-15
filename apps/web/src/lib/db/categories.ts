import { prisma } from './prisma';
import type { Category, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { NotFoundError, ConflictError } from './errors';
import { parseCategory,type CategoryInput } from './category-validation';
export type CategoryCreateInput=CategoryInput;
export type CategoryUpdateInput=Partial<CategoryInput>;
type Tx=Prisma.TransactionClient;
const snapshot=(c:Category)=>({name:c.name,type:c.type,parentId:c.parentId,order:c.order,isActive:c.isActive});
async function audit(tx:Tx,actorId:string|undefined,action:string,before:Category|null,after:Category){
  await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'category',entityId:after.id,action,changes:{before:before?snapshot(before):null,after:snapshot(after)}}});
}
async function lockTree(tx:Tx){await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-category-tree'))`;}
export class CategoryRepository {
  async findTree():Promise<Category[]>{
    return prisma.category.findMany({where:{isActive:true},orderBy:[{parentId:{sort:'asc',nulls:'first'}},{order:'asc'}]});
  }
  async findByType(type:string):Promise<Category[]>{
    return prisma.category.findMany({where:{type,isActive:true},orderBy:{order:'asc'}});
  }
  async findUnique(id:string):Promise<Category|null>{return prisma.category.findUnique({where:{id}});}
  async create(data:CategoryCreateInput,actorId?:string):Promise<Category>{
    data=parseCategory(data) as CategoryInput;
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      await lockTree(tx);
      const created=await tx.category.create({data:{...data,id:randomUUID(),updatedAt:new Date()}});
      await audit(tx,actorId,'create',null,created);
      return created;
    });
  }
  async update(id:string,data:CategoryUpdateInput,actorId?:string):Promise<Category>{
    data=parseCategory(data,true);
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      await lockTree(tx);
      const old=await tx.category.findUnique({where:{id}});
      if(!old)throw new NotFoundError('Статья не найдена.');
      const updated=await tx.category.update({where:{id},data:{...data,updatedAt:new Date()}});
      await audit(tx,actorId,'update',old,updated);
      return updated;
    });
  }
  async delete(id:string,actorId?:string):Promise<Category>{
    return prisma.$transaction(async extended=>{
      const tx=extended as unknown as Tx;
      await lockTree(tx);
      const old=await tx.category.findUnique({where:{id}});
      if(!old)throw new NotFoundError('Статья не найдена.');
      if(!old.isActive)throw new ConflictError('Статья уже неактивна.');
      const updated=await tx.category.update({where:{id},data:{isActive:false,updatedAt:new Date()}});
      await audit(tx,actorId,'deactivate',old,updated);
      return updated;
    });
  }
  async count(where?:Prisma.CategoryWhereInput):Promise<number>{return prisma.category.count({where:{...where,isActive:true}});}
}
export const categories=new CategoryRepository();
export default categories;
