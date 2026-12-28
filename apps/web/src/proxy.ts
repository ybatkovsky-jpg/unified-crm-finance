import {NextRequest,NextResponse} from 'next/server';
import {resolveSession,type SessionUser} from '@/lib/auth/session';
import {SESSION_COOKIE} from '@/lib/auth/cookies';
import {pathToSection,effectiveSections,hasSection} from '@/lib/auth/roles';
import {SECTION_HOME} from '@/components/layout/section-home';
import {claimsModuleEnabled,learningModuleEnabled} from '@/lib/auth/pilot-scope';
import {stateChangingOriginDenied} from '@/lib/auth/trusted-origin';

const PUBLIC=new Set(['/','/login','/privacy','/privacy/','/api/health','/api/auth/login','/api/auth/logout','/signature/interior.webp','/signature/brand.webp','/favicon.ico']);
/** State-changing routes with their own authentication (bearer secret, signed integrations). */
const CSRF_EXEMPT=new Set(['/api/finance/outbox/drain']);

/** Server-side pilot scope switches (REL-03-FIX-01): disabled module is unreachable. */
function pilotScopeBlock(pathname:string,api:boolean):NextResponse|null{
  const claims=pathname==='/api/claims'||pathname.startsWith('/api/claims/')||pathname==='/claims'||pathname.startsWith('/claims/');
  if(claims&&!claimsModuleEnabled())return api?NextResponse.json({error:'Not found'},{status:404}):new NextResponse('Not found',{status:404});
  const learning=pathname==='/api/learning'||pathname.startsWith('/api/learning/')||pathname==='/learning'||pathname.startsWith('/learning/');
  if(learning&&!learningModuleEnabled())return api?NextResponse.json({error:'Not found'},{status:404}):new NextResponse('Not found',{status:404});
  return null;
}
export async function proxy(request:NextRequest){
  const pathname=request.nextUrl.pathname;
  const api=pathname.startsWith('/api/');
  // CSRF/origin gate for every state-changing request, including public login/logout.
  if(!CSRF_EXEMPT.has(pathname)&&stateChangingOriginDenied(request)){
    return api?NextResponse.json({error:'Forbidden',message:'Untrusted request origin'},{status:403}):new NextResponse('Forbidden',{status:403});
  }
  if(PUBLIC.has(pathname)||pathname.startsWith('/_next/'))return NextResponse.next();
  const blocked=pilotScopeBlock(pathname,api);
  if(blocked)return blocked;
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
