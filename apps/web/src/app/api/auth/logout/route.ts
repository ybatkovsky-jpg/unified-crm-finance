import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { SESSION_COOKIE } from '@/lib/auth/cookies';
import {verifySession} from '@/lib/auth/jwt';
import {sessionDigest} from '@/lib/auth/session';
import {prisma} from '@/lib/db/prisma';
export async function POST(){
  const store=await cookies();
  const token=store.get(SESSION_COOKIE)?.value;
  const payload=token?await verifySession(token):null;
  if(token&&payload?.sid){
    await prisma.refreshToken.updateMany({where:{id:payload.sid,userId:payload.sub,token:sessionDigest(token),revokedAt:null},data:{revokedAt:new Date()}});
  }
  store.delete(SESSION_COOKIE);
  return NextResponse.json({ok:true});
}
