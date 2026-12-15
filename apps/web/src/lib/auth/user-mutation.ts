import type {Prisma} from '@prisma/client';
/** Serialize user status/role changes; don't remove the last existing active holder of a protected role. */
export async function lockUserAdministration(tx:Prisma.TransactionClient){
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`;
}
export async function hasLiveLeadership(tx:Prisma.TransactionClient,actorId:string){
  return !!await tx.user.findFirst({where:{id:actorId,isActive:true,deletedAt:null,UserRole:{some:{Role:{code:{in:['admin','director']}}}}},select:{id:true}});
}
export async function canRemoveLeadership(tx:Prisma.TransactionClient,userId:string,active:boolean,oldRoles:string[],nextActive:boolean,nextRoles:string[]){
  if(!active)return true;
  for(const role of ['admin','director']){
    if(oldRoles.includes(role)&&(!nextActive||!nextRoles.includes(role))){
      const remaining=await tx.userRole.count({where:{userId:{not:userId},Role:{code:role},User:{isActive:true,deletedAt:null}}});
      if(remaining===0)return false;
    }
  }
  return true;
}
