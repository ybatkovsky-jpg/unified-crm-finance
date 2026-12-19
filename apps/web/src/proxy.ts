import {NextRequest,NextResponse} from 'next/server';
import {resolveSession,type SessionUser} from '@/lib/auth/session';
import {SESSION_COOKIE} from '@/lib/auth/cookies';
import {pathToSection,effectiveSections,hasSection} from '@/lib/auth/roles';
import {SECTION_HOME} from '@/components/layout/section-home';

const PUBLIC=new Set(['/','/login','/privacy','/privacy/','/api/health','/api/auth/login','/api/auth/logout','/signature/interior.webp','/signature/brand.webp','/favicon.ico']);
export async function proxy(request:NextRequest){
  const pathname=request.nextUrl.pathname;
  if(PUBLIC.has(pathname)||pathname.startsWith('/_next/'))return NextResponse.next();
  const api=pathname.startsWith('/api/');
  const token=request.cookies.get(SESSION_COOKIE)?.value;
  let actor:SessionUser|null=null;
  try{if(token)actor=await resolveSession(token);}
  catch{
    return api?NextResponse.json({error:'Authentication unavailable'},{status:503}):
      new NextResponse('Authentication unavailable',{status:503});
  }
  if(!actor){
    if(api)return NextResponse.json({error:'Unauthorized'},{status:401});
    const url=request.nextUrl.clone();url.pathname='/login';url.search='';url.searchParams.set('next',pathname);
    const response=NextResponse.redirect(url);response.cookies.delete(SESSION_COOKIE);return response;
  }
  if(!api){
    const section=pathToSection(pathname);
    if(section&&!hasSection(actor.roleCodes,section)){
      const url=request.nextUrl.clone();
      url.pathname=SECTION_HOME[effectiveSections(actor.roleCodes)[0]??'crm']??'/deals';
      url.search='';return NextResponse.redirect(url);
    }
  }
  const response=NextResponse.next();
  response.headers.set('X-Request-Id',request.headers.get('X-Request-Id')||crypto.randomUUID());
  return response;
}
export const config={matcher:['/((?!_next/static|_next/image|favicon.ico).*)']};
