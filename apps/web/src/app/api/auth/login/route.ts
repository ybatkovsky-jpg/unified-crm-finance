import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { prisma } from '@/lib/db/prisma';
import { verifyPassword } from '@/lib/auth/password';
import { signSession } from '@/lib/auth/jwt';
import { SESSION_COOKIE, sessionCookieOptions } from '@/lib/auth/cookies';
import {randomUUID} from 'node:crypto';
import {sessionDigest} from '@/lib/auth/session';
import { isRoleCode } from '@/lib/auth/roles';
import { checkRateLimit, getClientIP } from '@/lib/auth/rate-limiter';
import { trustedBrokerLogin } from '@/lib/auth/trusted-broker-client';

export async function POST(request: Request) {
  // Rate limiting: 5 попыток в минуту на IP
  const clientIP = getClientIP(request);
  const rateLimitMax = parseInt(process.env.RATE_LIMIT_AUTH_PER_MIN || '5');
  const { allowed, remaining, resetAt } = checkRateLimit(`login:${clientIP}`, rateLimitMax, 60_000);
  if (!allowed) {
    return NextResponse.json(
      { error: 'Слишком много попыток. Попробуйте позже.' },
      {
        status: 429,
        headers: {
          'Retry-After': String(Math.ceil((resetAt - Date.now()) / 1000)),
          'X-RateLimit-Remaining': '0',
        },
      },
    );
  }

  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  if (!email || !password) {
    return NextResponse.json({ error: 'Введите email и пароль' }, { status: 400 });
  }

  if (process.env.AUTH_TRUSTED_PUBLIC_KEY) {
    try {
      const session = await trustedBrokerLogin(email, password);
      if (!session) return NextResponse.json({ error: 'Неверный email или пароль' }, { status: 401 });
      if (!session.token || !session.user?.id) throw new Error('BROKER_RESPONSE');
      const store = await cookies();
      store.set(SESSION_COOKIE, session.token, sessionCookieOptions);
      const { id, email: userEmail, name, roleCodes } = session.user;
      return NextResponse.json({ user: { id, email: userEmail, name, roleCodes } });
    } catch {
      return NextResponse.json({ error: 'Служба авторизации недоступна. Попробуйте позже.' }, { status: 503 });
    }
  }

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true,
      email: true,
      name: true,
      passwordHash: true,
      isActive: true,
      deletedAt: true,
      UserRole: { select: { Role: { select: { code: true } } } },
    },
  });
  if (!user || !user.isActive || user.deletedAt) {
    return NextResponse.json({ error: 'Неверный email или пароль' }, { status: 401 });
  }

  const ok = await verifyPassword(password, user.passwordHash);
  if (!ok) {
    return NextResponse.json({ error: 'Неверный email или пароль' }, { status: 401 });
  }

  const roleCodes = user.UserRole.map((ur) => ur.Role.code).filter(isRoleCode);
  if (roleCodes.length === 0) {
    return NextResponse.json({ error: 'У пользователя не назначена роль' }, { status: 403 });
  }

  const sid=randomUUID();
  const token = await signSession({
    sid,
    sub: user.id,
    email: user.email,
    name: user.name,
    roleCodes,
  });
  await prisma.$transaction(async tx=>{
    const now=new Date();
    const locked=await tx.user.updateMany({where:{id:user.id,passwordHash:user.passwordHash,isActive:true,deletedAt:null},data:{lastLoginAt:now}});
    if(locked.count!==1)throw new Error('Credentials changed during login');
    await tx.refreshToken.create({data:{id:sid,token:sessionDigest(token),userId:user.id,expiresAt:new Date(now.getTime()+sessionCookieOptions.maxAge*1000)}});
  });
  const store = await cookies();
  store.set(SESSION_COOKIE, token, sessionCookieOptions);

  return NextResponse.json({
    user: { id: user.id, email: user.email, name: user.name, roleCodes },
  });
}
