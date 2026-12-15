import {beforeEach,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
const {session,repo,storage}=vi.hoisted(()=>({session:{getSession:vi.fn()},repo:{findByStorageKey:vi.fn()},storage:{openStoredFile:vi.fn()}}));
vi.mock('@/lib/auth/session',()=>session);
vi.mock('@/lib/db/files',()=>({files:repo}));
vi.mock('@/lib/storage/s3',()=>storage);
import {GET} from '@/app/api/files/download/route';
const req=(key='general/temp/file.txt')=>new NextRequest('http://localhost/api/files/download?key='+encodeURIComponent(key));
beforeEach(()=>{vi.resetAllMocks();session.getSession.mockResolvedValue({id:'owner',roleCodes:['manager_designer']});repo.findByStorageKey.mockResolvedValue({uploadedBy:'owner',fileName:'file.txt',storageKey:'general/temp/file.txt',bucket:'local'});storage.openStoredFile.mockImplementation(async()=>new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('test'));c.close()}}));});
describe('authenticated download gateway',()=>{
  it('requires live session before lookup',async()=>{session.getSession.mockResolvedValue(null);expect((await GET(req())).status).toBe(401);expect(repo.findByStorageKey).not.toHaveBeenCalled();});
  it('rejects invalid key before lookup',async()=>{expect((await GET(req('../bad'))).status).toBe(400);expect(repo.findByStorageKey).not.toHaveBeenCalled();});
  it('rejects deleted/missing metadata',async()=>{repo.findByStorageKey.mockResolvedValue(null);expect((await GET(req())).status).toBe(404);expect(storage.openStoredFile).not.toHaveBeenCalled();});
  it('does not open foreign object',async()=>{session.getSession.mockResolvedValue({id:'other',roleCodes:['manager_designer']});expect((await GET(req())).status).toBe(404);expect(storage.openStoredFile).not.toHaveBeenCalled();});
  it.each(['local','private-s3'])('streams authorized %s object',async bucket=>{repo.findByStorageKey.mockResolvedValue({uploadedBy:'owner',fileName:'file.txt',storageKey:'general/temp/file.txt',bucket});const res=await GET(req());expect(res.status).toBe(200);expect(res.headers.get('cache-control')).toBe('private, no-store');expect(res.headers.get('content-disposition')).toContain('attachment');expect(await res.text()).toBe('test');expect(storage.openStoredFile).toHaveBeenCalledWith('general/temp/file.txt',bucket);});
  it('administrator can retrieve another owner file',async()=>{session.getSession.mockResolvedValue({id:'admin',roleCodes:['admin']});expect((await GET(req())).status).toBe(200);});
  it('storage missing maps to 404',async()=>{storage.openStoredFile.mockRejectedValue({name:'NoSuchKey'});expect((await GET(req())).status).toBe(404);});
  it('storage outage returns generic 503',async()=>{storage.openStoredFile.mockRejectedValue(new Error('private error'));const res=await GET(req());expect(res.status).toBe(503);expect(await res.json()).toEqual({error:'File unavailable'});});
});
