import {beforeEach,describe,it,expect,vi} from 'vitest';
const {session,settings,files,storage}=vi.hoisted(()=>({session:{getSession:vi.fn()},settings:{getBrandLogoFileId:vi.fn()},files:{findUnique:vi.fn()},storage:{openStoredFile:vi.fn()}}));
vi.mock('@/lib/auth/session',()=>session);
vi.mock('@/lib/db/settings',()=>({settings}));
vi.mock('@/lib/db/files',()=>({files}));
vi.mock('@/lib/storage/s3',()=>storage);
import {GET} from '@/app/api/settings/brand/image/route';
import {isBrandImage} from '@/lib/storage/brand-image';
beforeEach(()=>{vi.resetAllMocks();session.getSession.mockResolvedValue({id:'other',roleCodes:['installer']});settings.getBrandLogoFileId.mockResolvedValue('approved-logo');files.findUnique.mockResolvedValue({id:'approved-logo',uploadedBy:'admin',mimeType:'image/png',storageKey:'brand/logo/image.png',bucket:'local'});storage.openStoredFile.mockImplementation(async()=>new ReadableStream({start(c){c.enqueue(new Uint8Array([1,2,3]));c.close()}}));});
describe('shared configured brand asset',()=>{
  it('denies anonymous before lookup',async()=>{session.getSession.mockResolvedValue(null);expect((await GET()).status).toBe(401);expect(settings.getBrandLogoFileId).not.toHaveBeenCalled();});
  it('authorized employee sees only configured brand asset',async()=>{const res=await GET();expect(res.status).toBe(200);expect(res.headers.get('content-type')).toBe('image/png');expect(res.headers.get('content-disposition')).toBe('inline');expect(files.findUnique).toHaveBeenCalledWith('approved-logo');expect(storage.openStoredFile).toHaveBeenCalledWith('brand/logo/image.png','local');});
  it('no configured logo returns 404',async()=>{settings.getBrandLogoFileId.mockResolvedValue(null);expect((await GET()).status).toBe(404);expect(files.findUnique).not.toHaveBeenCalled();});
  it.each(['application/pdf','text/html','image/svg+xml',null])('denies non-raster asset %s',async mimeType=>{files.findUnique.mockResolvedValue({mimeType});expect((await GET()).status).toBe(404);expect(storage.openStoredFile).not.toHaveBeenCalled();});
  it.each(['image/png','image/jpeg','image/gif','image/webp'])('permits existing supported raster format %s',v=>expect(isBrandImage(v)).toBe(true));
});
