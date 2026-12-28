import { cookies } from 'next/headers';
import {createHash} from 'node:crypto';
export const sessionDigest=(token:string)=>createHash('sha256').update(token).digest('hex');
import { prisma } from '@/lib/db/prisma';
import type { Prisma } from '@prisma/client';
import { verifySession } from './jwt';
import { SESSION_COOKIE } from './cookies';
import { isRoleCode, type RoleCode } from './roles';

type SessionRow = {
  user_id: string;
  email: string;
  name: string;
  role_codes: string[] | null;
  sid: string;
  expires_at: Date | string;
};

export interface SessionUser {
  id: string;
  email: string;
  name: string;
  roleCodes: RoleCode[]; // может быть несколько ролей
  isActive: boolean;
}

async function loadSession(
  token: string,
  tx: Pick<Prisma.TransactionClient, '$queryRaw'>,
  lock: boolean,
): Promise<SessionUser | null> {
  const payload = await verifySession(token);
  if (!payload?.sid) return null;
  const digest = sessionDigest(token);
  const rows = lock
    ? await tx.$queryRaw<SessionRow[]>`SELECT * FROM crm_identity_guard.lock_session(${digest})`
    : await tx.$queryRaw<SessionRow[]>`SELECT * FROM crm_identity_guard.resolve_session(${digest})`;
  const row = rows[0];
  if (!row || row.user_id !== payload.sub || row.sid !== payload.sid) return null;
  const roleCodes = (row.role_codes ?? []).filter(isRoleCode);
  if (roleCodes.length === 0) return null;
  return {
    id: row.user_id,
    email: row.email,
    name: row.name,
    roleCodes,
    isActive: true,
  };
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

/** Raw signed session cookie value for a trusted broker grant request (never log it). */
export async function getSessionToken(): Promise<string | null> {
  const store = await cookies();
  return store.get(SESSION_COOKIE)?.value ?? null;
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
  return loadSession(token, tx, true);
}

/** Resolve a signed cookie against the current database session and role state. */
export async function resolveSession(token:string,tx:Prisma.TransactionClient = prisma as unknown as Prisma.TransactionClient):Promise<SessionUser|null>{
  return loadSession(token, tx, false);
}

export async function requireSession(): Promise<SessionUser> {
  const session = await getSession();
  if (!session) {
    throw new Error('UNAUTHORIZED');
  }
  return session;
}
