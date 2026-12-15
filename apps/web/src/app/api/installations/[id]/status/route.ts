/**
 * Installation Status Transition API (PROJ-10)
 *
 * PATCH /api/installations/[id]/status
 * Body: { status: "advance_paid" | "started" | "completed" | "cancelled" }
 *
 * Status machine: planned → advance_paid → started → completed (+ cancelled from any)
 */

import { NextRequest, NextResponse } from 'next/server';
import { installations,type InstallationStatus } from '@/lib/db/installation';
import { getSession } from '@/lib/auth/session';
import { canModify, isAdminOrDirector, requireSectionWrite } from '@/lib/auth/permissions';
import { getProjectManagerId } from '@/lib/db/projects';
import { mapErrorToResponse } from '@/lib/api/error-mapping';
import {logisticsError} from '@/lib/db/logistics-access';
import {objectBody} from '@/lib/db/production-lifecycle';

interface RouteParams {
  params: Promise<{ id: string }>;
}

export async function PATCH(
  request: NextRequest,
  { params }: RouteParams
): Promise<NextResponse> {
  try {
    const { id } = await params;
    const body = objectBody(await request.json().catch(() => null),['status','paymentExceptionReason','userId']);

    const session = await getSession();
    if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    const denied = requireSectionWrite(session, 'projects');
    if (denied) return denied;
    const existing = await installations.findById(id);
    if (!existing) return NextResponse.json({ error: 'Not found', message: 'Installation not found' }, { status: 404 });
    const managerId = existing.projectId ? await getProjectManagerId(existing.projectId) : null;
    if (!isAdminOrDirector(session) && !canModify(session, managerId === session.id)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    if (!body?.status) {
      return NextResponse.json(
        { error: 'Validation failed', message: 'status is required' },
        { status: 400 }
      );
    }

    let exception: { userId: string; reason: string } | undefined;
    if (body.paymentExceptionReason !== undefined) {
      if (!isAdminOrDirector(session)) {
        return NextResponse.json({ error: 'Forbidden', message: 'Исключение подтверждает директор или администратор.' }, { status: 403 });
      }
      const reason = typeof body.paymentExceptionReason === 'string' ? body.paymentExceptionReason.trim() : '';
      if (!reason || reason.length > 1000 || body.status !== 'started') {
        return NextResponse.json({ error: 'Validation failed', message: 'Укажите причину исключения для начала монтажа.' }, { status: 400 });
      }
      exception = { userId: session.id, reason };
    }
    const updated = await installations.transitionStatus(id, body.status as InstallationStatus, exception,session);
    const result = await installations.findById(updated.id);
    return NextResponse.json({ data: result });
  } catch (error) {
    return logisticsError(error, 'update installation status');
  }
}
