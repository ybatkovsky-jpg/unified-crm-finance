import {NextRequest,NextResponse} from 'next/server';
import {getSession} from '@/lib/auth/session';
import {isAdmin} from '@/lib/auth/permissions';
import {files} from '@/lib/db/files';
import {validStorageKey} from '@/lib/storage/storage-key';
import {readLocalFile,storageMode} from '@/lib/storage/s3';
export async function GET(request:NextRequest):Promise<Response>{
  const actor=await getSession();
  if(!actor)return NextResponse.json({error:'Unauthorized'},{status:401});
  const key=request.nextUrl.searchParams.get('key');
  if(!validStorageKey(key))return NextResponse.json({error:'Validation failed'},{status:400});
  const file=await files.findByStorageKey(key);
  if(!file||(!isAdmin(actor)&&file.uploadedBy!==actor.id)||storageMode()!=='local')return NextResponse.json({error:'Not found'},{status:404});
  try{
    const bytes=await readLocalFile(file.storageKey);
    const name=encodeURIComponent(file.fileName).replace(/['()*]/g,char=>'%'+char.charCodeAt(0).toString(16));
    return new Response(new Uint8Array(bytes),{headers:{'Content-Type':'application/octet-stream','Content-Disposition':`attachment; filename*=UTF-8''${name}`,'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  }catch(error){
    if((error as NodeJS.ErrnoException).code==='ENOENT')return NextResponse.json({error:'Not found'},{status:404});
    return NextResponse.json({error:'File unavailable'},{status:503});
  }
}
