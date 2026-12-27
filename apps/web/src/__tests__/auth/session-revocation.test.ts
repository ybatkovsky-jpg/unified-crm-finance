import {describe,it,expect,vi,beforeEach,afterEach} from 'vitest';
const {db,store,jwt}=vi.hoisted(()=>({db:{$queryRaw:vi.fn(),refreshToken:{updateMany:vi.fn()}},store:{get:vi.fn(),delete:vi.fn()},jwt:{verifySession:vi.fn()}}));
vi.mock('next/headers',()=>({cookies:async()=>store}));
vi.mock('@/lib/db/prisma',()=>({prisma:db}));
vi.mock('@/lib/auth/jwt',()=>jwt);
import {getSession,getSessionForUpdate,sessionDigest} from '@/lib/auth/session';
import {POST as logout} from '@/app/api/auth/logout/route';
const payload={sub:'u',sid:'s',email:'u@test.local',name:'User',roleCodes:['admin']};
const row={user_id:'u',email:'u@test.local',name:'User',role_codes:['manager_designer'],sid:'s',expires_at:new Date(Date.now()+60000)};
beforeEach(()=>{vi.resetAllMocks();store.get.mockReturnValue({value:'signed-token'});jwt.verifySession.mockResolvedValue(payload);db.$queryRaw.mockResolvedValue([row]);});
describe('database-backed session',()=>{
 it('requires cookie',async()=>{store.get.mockReturnValue(undefined);expect(await getSession()).toBeNull();expect(jwt.verifySession).not.toHaveBeenCalled();});
 it('requires verified token',async()=>{jwt.verifySession.mockResolvedValue(null);expect(await getSession()).toBeNull();expect(db.$queryRaw).not.toHaveBeenCalled();});
 it('requires persisted session ID',async()=>{jwt.verifySession.mockResolvedValue({...payload,sid:undefined});expect(await getSession()).toBeNull();expect(db.$queryRaw).not.toHaveBeenCalled();});
 it('rejects missing/revoked/expired/disabled database session',async()=>{db.$queryRaw.mockResolvedValue([]);expect(await getSession()).toBeNull();});
 it('checks digest in identity guard and reloads current role, not JWT role',async()=>{
   expect(await getSession()).toMatchObject({id:'u',email:'u@test.local',roleCodes:['manager_designer']});
   expect(db.$queryRaw).toHaveBeenCalledTimes(1);
   const call=db.$queryRaw.mock.calls[0];
   expect(call[0].join('?')).toContain('crm_identity_guard.resolve_session');
   expect(call[1]).toBe(sessionDigest('signed-token'));
 });
 it('rejects session resolved for a different subject or sid',async()=>{
   db.$queryRaw.mockResolvedValueOnce([{...row,user_id:'other'}]);
   expect(await getSession()).toBeNull();
   db.$queryRaw.mockResolvedValueOnce([{...row,sid:'other'}]);
   expect(await getSession()).toBeNull();
 });
 it('rejects missing or unknown roles',async()=>{
   db.$queryRaw.mockResolvedValueOnce([{...row,role_codes:[]}]);
   expect(await getSession()).toBeNull();
   db.$queryRaw.mockResolvedValueOnce([{...row,role_codes:['not_a_role']}]);
   expect(await getSession()).toBeNull();
 });
 it('lock_session variant returns the same user and asks identity guard for locking lookup',async()=>{
   const tx={$queryRaw:vi.fn().mockResolvedValue([row])};
   expect(await getSessionForUpdate(tx as never)).toMatchObject({id:'u',roleCodes:['manager_designer']});
   expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
   expect(tx.$queryRaw.mock.calls[0][0].join('?')).toContain('crm_identity_guard.lock_session');
   expect(tx.$queryRaw.mock.calls[0][1]).toBe(sessionDigest('signed-token'));
 });
 it('logout revokes only matching token',async()=>{expect((await logout()).status).toBe(200);expect(db.refreshToken.updateMany).toHaveBeenCalledWith({where:{id:'s',userId:'u',token:sessionDigest('signed-token'),revokedAt:null},data:{revokedAt:expect.any(Date)}});expect(store.delete).toHaveBeenCalledWith('pro_session');});
 it('invalid logout clears cookie without mutating sessions',async()=>{jwt.verifySession.mockResolvedValue(null);expect((await logout()).status).toBe(200);expect(db.refreshToken.updateMany).not.toHaveBeenCalled();expect(store.delete).toHaveBeenCalledWith('pro_session');});
});
describe('governance logout delegation',()=>{
 afterEach(()=>{vi.unstubAllGlobals();delete process.env.GOVERNANCE_ENABLED;delete process.env.GOVERNANCE_SERVICE_URL;});
 const reply=(status:number,body:unknown)=>({status,ok:status>=200&&status<300,json:async()=>body});
 it('uses only the trusted HTTP service when the feature flag is enabled',async()=>{
   process.env.GOVERNANCE_ENABLED='1';process.env.GOVERNANCE_SERVICE_URL='http://governance.invalid';
   const fetchMock=vi.fn().mockResolvedValue(reply(200,{ok:true,revoked:true}));
   vi.stubGlobal('fetch',fetchMock);
   expect((await logout()).status).toBe(200);
   expect(fetchMock).toHaveBeenCalledTimes(1);
   const [url,init]=fetchMock.mock.calls[0];
   expect(String(url)).toBe('http://governance.invalid/session/logout');
   expect(init.method).toBe('POST');
   expect(init.headers.Authorization).toBe('Bearer signed-token');
   expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
   expect(store.delete).toHaveBeenCalledWith('pro_session');
 });
 it('fails closed 503 when service is unavailable, with no direct-DML fallback',async()=>{
   process.env.GOVERNANCE_ENABLED='1';process.env.GOVERNANCE_SERVICE_URL='http://governance.invalid';
   vi.stubGlobal('fetch',vi.fn().mockRejectedValue(new Error('offline')));
   const response=await logout();
   expect(response.status).toBe(503);
   expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
   expect(store.delete).not.toHaveBeenCalled();
 });
 it('clears an invalid/expired cookie when service answers 401 without mutating via Prisma',async()=>{
   process.env.GOVERNANCE_ENABLED='1';process.env.GOVERNANCE_SERVICE_URL='http://governance.invalid';
   vi.stubGlobal('fetch',vi.fn().mockResolvedValue(reply(401,{ok:false,error:'UNAUTHORIZED'})));
   expect((await logout()).status).toBe(200);
   expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
   expect(store.delete).toHaveBeenCalledWith('pro_session');
 });
 it('fails closed 503 on malformed 2xx success contract and never clears the cookie',async()=>{
   process.env.GOVERNANCE_ENABLED='1';process.env.GOVERNANCE_SERVICE_URL='http://governance.invalid';
   for(const body of [{ok:true,revoked:'true'},{ok:true},{ok:'yes',revoked:true}]){
     vi.stubGlobal('fetch',vi.fn().mockResolvedValue(reply(200,body)));
     expect((await logout()).status).toBe(503);
   }
   expect(db.refreshToken.updateMany).not.toHaveBeenCalled();
   expect(store.delete).not.toHaveBeenCalled();
 });
});
