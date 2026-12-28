import { NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import type { Prisma } from '@prisma/client';
import { lockUserAdministration, hasLiveLeadership } from '@/lib/auth/user-mutation';
import { assignPublishedPrograms } from '@/lib/db/learning';
import { prisma } from '@/lib/db/prisma';
import { getSession } from '@/lib/auth/session';
import { hashPassword } from '@/lib/auth/password';
import { passwordPolicyError } from '@/lib/auth/password-policy';
import { isRoleCode } from '@/lib/auth/roles';
import { isAdminOrDirector } from '@/lib/auth/permissions';

/** Управление пользователями — только админ или директор. */
async function requireDirector() {
  const session = await getSession();
  if (!session || !isAdminOrDirector(session)) return null;
  return session;
}

export async function GET() {
  if (!(await requireDirector())) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const users = await prisma.user.findMany({
    where: { deletedAt: null },
    select: {
      id: true,
      email: true,
      name: true,
      isActive: true,
      lastLoginAt: true,
      UserRole: { select: { Role: { select: { code: true, name: true } } } },
      GoogleCalendarConnection: { select: { googleEmail: true, status: true } },
    },
    orderBy: { email: 'asc' },
  });
  const data = users.map((u) => ({
    id: u.id,
    email: u.email,
    name: u.name,
    isActive: u.isActive,
    lastLoginAt: u.lastLoginAt,
    roleCodes: u.UserRole.map((ur) => ur.Role.code).filter(isRoleCode),
    roleNames: u.UserRole.map((ur) => ur.Role.name),
    googleCalendar: u.GoogleCalendarConnection
      ? { email: u.GoogleCalendarConnection.googleEmail, status: u.GoogleCalendarConnection.status }
      : null,
  }));
  return NextResponse.json({ data });
}

export async function POST(request: Request) {
  const actor = await requireDirector();
  if (!actor) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }
  const body = await request.json().catch(() => ({} as Record<string, unknown>));
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : '';
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const password = typeof body.password === 'string' ? body.password : '';
  const rawRoles = Array.isArray(body.roleCodes)
    ? body.roleCodes
    : typeof body.roleCode === 'string'
      ? [body.roleCode]
      : [];
  const roleCodes = rawRoles.filter((c: unknown): c is string => typeof c === 'string').filter(isRoleCode);

  const passwordError = passwordPolicyError(password);
  if (!email || !name || passwordError || roleCodes.length === 0) {
    return NextResponse.json(
      { error: passwordError ?? 'Укажите email, ФИО, пароль и хотя бы одну роль' },
      { status: 400 }
    );
  }

  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    return NextResponse.json({ error: 'Пользователь с таким email уже есть' }, { status: 400 });
  }
  const roles = await prisma.role.findMany({ where: { code: { in: roleCodes } } });
  if (roles.length !== roleCodes.length) {
    return NextResponse.json({ error: 'Одна из ролей не найдена' }, { status: 400 });
  }

  const userId = randomUUID();
  const passwordHash = await hashPassword(password);
  const created = await prisma.$transaction(async extended => {
    const tx = extended as unknown as Prisma.TransactionClient;
    await lockUserAdministration(tx);
    if (!await hasLiveLeadership(tx, actor.id)) return false;
    await tx.user.create({
    data: {
      id: userId,
      email,
      name,
      passwordHash,
      isActive: true,
      updatedAt: new Date(),
      UserRole: { create: roles.map((r) => ({ roleId: r.id })) },
    },
    });
    await assignPublishedPrograms(tx, userId, actor.id);
    return true;
  });
  if (!created) return NextResponse.json({error: "Forbidden"}, {status: 403});

  return NextResponse.json({ user: { id: userId, email, name, roleCodes } }, { status: 201 });
}
