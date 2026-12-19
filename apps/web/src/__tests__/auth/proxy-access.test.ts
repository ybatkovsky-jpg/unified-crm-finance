import {describe,it,expect,vi,beforeEach} from 'vitest';
import {NextRequest} from 'next/server';
const {resolveSession}=vi.hoisted(()=>({resolveSession:vi.fn()}));
vi.mock('@/lib/auth/session',()=>({resolveSession}));
import {proxy} from '@/proxy';
const req=(path:string,token?:string)=>new NextRequest('http://localhost'+path,{headers:token?{cookie:'pro_session='+token}:{}});
beforeEach(()=>{vi.resetAllMocks();resolveSession.mockResolvedValue(null);});
describe('global database session gate',()=>{
 it.each(['/','/api/health','/api/auth/login','/api/auth/logout','/login','/privacy','/privacy/'])('public exact path %s',async path=>{expect((await proxy(req(path))).status).toBe(200);expect(resolveSession).not.toHaveBeenCalled();});
 it.each(['/api/auth/me','/api/pipelines','/api/files/download?key=a','/api/auth/unknown'])('requires live session for %s',async path=>{expect((await proxy(req(path,'revoked'))).status).toBe(401);expect(resolveSession).toHaveBeenCalledWith('revoked');});
 it('anonymous API denied',async()=>{expect((await proxy(req('/api/deals'))).status).toBe(401);expect(resolveSession).not.toHaveBeenCalled();});
 it('revoked page redirects to login',async()=>{const res=await proxy(req('/deals','revoked'));expect(res.headers.get('location')).toContain('/login?next=');});
 it('database outage fails closed',async()=>{resolveSession.mockRejectedValue(new Error('db offline'));expect((await proxy(req('/api/deals','valid'))).status).toBe(503);});
 it('active role permits protected API',async()=>{resolveSession.mockResolvedValue({roleCodes:['manager_designer']});expect((await proxy(req('/api/deals','active'))).status).toBe(200);});
 it('current database role governs page access',async()=>{resolveSession.mockResolvedValue({roleCodes:['installer']});expect((await proxy(req('/finance','active'))).headers.get('location')).not.toBeNull();});
});
