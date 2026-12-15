import {describe,it,expect,vi,beforeEach} from 'vitest';
import type {Prisma} from '@prisma/client';
import {canRemoveLeadership,hasLiveLeadership,lockUserAdministration} from '@/lib/auth/user-mutation';
import {isRoleCode} from '@/lib/auth/roles';
const db={userRole:{count:vi.fn()},user:{findFirst:vi.fn()},$queryRaw:vi.fn()};
const tx=db as unknown as Prisma.TransactionClient;
beforeEach(()=>vi.resetAllMocks());
describe('leadership continuity',()=>{
 it.each(['admin','director'])('blocks last active %s deactivation',async role=>{db.userRole.count.mockResolvedValue(0);expect(await canRemoveLeadership(tx,'u',true,[role],false,[role])).toBe(false);});
 it.each(['admin','director'])('blocks last active %s demotion',async role=>{db.userRole.count.mockResolvedValue(0);expect(await canRemoveLeadership(tx,'u',true,[role],true,['installer'])).toBe(false);});
 it('permits removing a redundant director',async()=>{db.userRole.count.mockResolvedValue(1);expect(await canRemoveLeadership(tx,'u',true,['director'],false,[])).toBe(true);expect(db.userRole.count).toHaveBeenCalledWith({where:{userId:{not:'u'},Role:{code:'director'},User:{isActive:true,deletedAt:null}}});});
 it('checks both roles independently',async()=>{db.userRole.count.mockResolvedValueOnce(1).mockResolvedValueOnce(0);expect(await canRemoveLeadership(tx,'u',true,['admin','director'],false,[])).toBe(false);});
 it('does not prevent cleanup of already inactive user',async()=>{expect(await canRemoveLeadership(tx,'u',false,['director'],false,[])).toBe(true);expect(db.userRole.count).not.toHaveBeenCalled();});
 it('allows ordinary staff status change',async()=>{expect(await canRemoveLeadership(tx,'u',true,['supply'],false,[])).toBe(true);expect(db.userRole.count).not.toHaveBeenCalled();});
 it('rejects actor who lost leadership while waiting',async()=>{db.user.findFirst.mockResolvedValue(null);expect(await hasLiveLeadership(tx,'u')).toBe(false);});
 it('serializes competing writes with an advisory transaction lock',async()=>{await lockUserAdministration(tx);expect(db.$queryRaw).toHaveBeenCalledTimes(1);});
 it.each(['constructor','toString','__proto__','owner'])('rejects invalid role %s',role=>expect(isRoleCode(role)).toBe(false));
});
