import {describe,it,expect,vi,beforeEach} from 'vitest';
import type {SessionUser} from '@/lib/auth/session';
import type {RoleCode} from '@/lib/auth/roles';
const {session,db}=vi.hoisted(()=>({session:{getSession:vi.fn()},db:{contact:{findFirst:vi.fn()},contract:{findFirst:vi.fn()},fileEntity:{findFirst:vi.fn()}}}));
vi.mock('@/lib/auth/session',()=>session);
vi.mock('@/lib/db/prisma',()=>({prisma:db}));
import {contactScope,contractScope,dealScope,crmActor,requireContract,canUseContact,canAttachFile} from '@/lib/auth/crm-scope';
const user=(role:RoleCode):SessionUser=>({id:'m1',name:'Test',email:'test@example.test',isActive:true,roleCodes:[role]});
beforeEach(()=>{vi.resetAllMocks();session.getSession.mockResolvedValue(user('manager_designer'));});
describe('CRM scope',()=>{
  it.each(['admin','director'] as RoleCode[])('leadership scope %s',role=>{const actor=user(role);expect(contactScope(actor)).toEqual({deletedAt:null});expect(dealScope(actor)).toEqual({deletedAt:null});expect(contractScope(actor)).toEqual({deletedAt:null});});
  it('manager scopes all three entities',()=>{const actor=user('manager_designer');expect(contactScope(actor)).toEqual({deletedAt:null,ownerId:'m1'});expect(dealScope(actor)).toEqual({deletedAt:null,managerId:'m1'});expect(contractScope(actor)).toEqual({deletedAt:null,OR:[{Deal:{deletedAt:null,managerId:'m1'}},{dealId:null,Contact:{deletedAt:null,ownerId:'m1'}}]});});
  it('anonymous access denied before query',async()=>{session.getSession.mockResolvedValue(null);expect((await requireContract('k')).denied?.status).toBe(401);expect(db.contract.findFirst).not.toHaveBeenCalled();});
  it.each(['supply','accountant','technologist','installer','storekeeper'] as RoleCode[])('rejects non-CRM role %s',async role=>{session.getSession.mockResolvedValue(user(role));expect((await requireContract('k')).denied?.status).toBe(403);expect(db.contract.findFirst).not.toHaveBeenCalled();});
  it('foreign contract returns 404',async()=>{db.contract.findFirst.mockResolvedValue(null);expect((await requireContract('k')).denied?.status).toBe(404);expect(db.contract.findFirst).toHaveBeenCalledWith({where:{id:'k',...contractScope(user('manager_designer'))},select:{id:true}});});
  it('own contract accepted',async()=>{db.contract.findFirst.mockResolvedValue({id:'k'});expect((await requireContract('k')).actor?.id).toBe('m1');});
  it('foreign contact denied',async()=>{db.contact.findFirst.mockResolvedValue(null);expect(await canUseContact(user('manager_designer'),'c')).toBe(false);expect(db.contact.findFirst).toHaveBeenCalledWith({where:{id:'c',deletedAt:null,ownerId:'m1'},select:{id:true}});});
  it('file attachment preserves uploader restriction',async()=>{db.fileEntity.findFirst.mockResolvedValue(null);expect(await canAttachFile(user('manager_designer'),'f')).toBe(false);expect(db.fileEntity.findFirst).toHaveBeenCalledWith({where:{id:'f',uploadedBy:'m1'},select:{id:true}});});
});
