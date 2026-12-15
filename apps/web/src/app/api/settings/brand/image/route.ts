import {NextResponse} from 'next/server';
import {getSession} from '@/lib/auth/session';
import {settings} from '@/lib/db/settings';
import {files} from '@/lib/db/files';
import {openStoredFile} from '@/lib/storage/s3';
import {isBrandImage} from '@/lib/storage/brand-image';

/** A single explicitly shared visual asset, never a caller-selected file. */
export async function GET():Promise<Response>{
  if(!await getSession())return NextResponse.json({error:'Unauthorized'},{status:401});
  const id=await settings.getBrandLogoFileId();
  if(!id)return NextResponse.json({error:'Not found'},{status:404});
  const file=await files.findUnique(id);
  if(!file||!isBrandImage(file.mimeType))return NextResponse.json({error:'Not found'},{status:404});
  try{
    const body=await openStoredFile(file.storageKey,file.bucket);
    return new Response(body,{headers:{'Content-Type':file.mimeType,'Content-Disposition':'inline','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
  }catch{return NextResponse.json({error:'Logo unavailable'},{status:503});}
}
