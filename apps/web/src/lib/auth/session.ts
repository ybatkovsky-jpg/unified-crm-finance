import { cookies } from 'next/headers';
import {createHash} from 'node:crypto';
export const sessionDigest=(token:string)=>createHash('sha256').update(token).digest('hex');
import { prisma } from '@/lib/db/prisma';
import type { Prisma } from '@prisma/client';
import { verifySession } from './jwt';
import { SESSION_COOKIE } from './cookies';
import { isRoleCode, type RoleCode } from './roles';

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  roleCodes: RoleCode[]; // может быть несколько ролей
  isActive: boolean;
}

/**
 * Текущий пользователь по session-cookie (server-side).
 * Перечитывает роли/статус из БД. Удалённые (deletedAt) и заблокированные — null.
 */
export async function getSession(tx?: Prisma.TransactionClient): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  return token?resolveSession(token,tx):null;
}

/**
 * Re-read a live session under row locks. Call AFTER the user-administration
 * advisory lock: advisory -> User -> RefreshToken is the project-wide order.
 * Logout (RefreshToken update) serializes on the session row; role changes,
 * deactivation and password reset serialize on the advisory lock.
 */
export async function getSessionForUpdate(tx: Prisma.TransactionClient): Promise<SessionUser | null> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const payload = await verifySession(token);
  if (!payload?.sid) return null;
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${payload.sub} FOR UPDATE`;
  await tx.$queryRaw`SELECT id FROM "RefreshToken" WHERE id=${payload.sid} AND "userId"=${payload.sub} FOR UPDATE`;
  return resolveSession(token, tx);
}

/** Resolve a signed cookie against the current database session and role state. */
export async function resolveSession(token:string,tx:Prisma.TransactionClient = prisma as unknown as Prisma.TransactionClient):Promise<SessionUser|null>{
  const payload = await verifySession(token);
  if (!payload?.sid) return null;
  const activeSession=await tx.refreshToken.findFirst({where:{id:payload.sid,userId:payload.sub,token:sessionDigest(token),revokedAt:null,expiresAt:{gt:new Date()}},select:{id:true}});
  if(!activeSession)return null;

  const user = await tx.user.findUnique({
    where: { id: payload.sub },
    select: {
      id: true,
      email: true,
      name: true,
      isActive: true,
      deletedAt: true,
      UserRole: { select: { Role: { select: { code: true } } } },
    },
  });
  if (!user || !user.isActive || user.deletedAt) return null;

  const roleCodes = user.UserRole.map((ur) => ur.Role.code).filter(isRoleCode);
  if (roleCodes.length === 0) return null;

  return { id: user.id, email: user.email, name: user.name, roleCodes, isActive: user.isActive };
}

export async function requireSession(): Promise<SessionUser> {
  const session = await getSession();
  if (!session) {
    throw new Error('UNAUTHORIZED');
  }
  return session;
}
