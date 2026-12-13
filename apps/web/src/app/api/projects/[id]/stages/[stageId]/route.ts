/**
 * PATCH /api/projects/[id]/stages/[stageId]
 *
 * Update a project stage's dates, status, or completion.
 * Validates that endDate >= startDate.
 */

import { NextRequest, NextResponse } from 'next/server';
import { projects } from '@/lib/db/projects';
import { prisma } from '@/lib/db/prisma';
import { getSession } from '@/lib/auth/session';
import { isAdminOrDirector, requireSectionWrite } from '@/lib/auth/permissions';
import { requireOrderKickoff } from '@/lib/db/order-kickoff';
import { mapErrorToResponse } from '@/lib/api/error-mapping';

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string; stageId: string }> }
) {
  try {
    const { id, stageId } = await params;
    const session = await getSession();
    const denied = requireSectionWrite(session, 'projects');
    if (denied) return denied;
    if (!session) return NextResponse.json({ error: 'Unauthorized', message: 'Войдите в систему.' }, { status: 401 });
    const current = await prisma.projectStage.findFirst({
      where: { id: stageId, projectId: id, Project: { deletedAt: null } },
      select: { Project: { select: { managerId: true, status: true } } },
    });
    if (!current) return NextResponse.json({ error: 'Not found', message: 'Этап заказа не найден.' }, { status: 404 });
    if (!isAdminOrDirector(session) && current.Project.managerId !== session.id) {
      return NextResponse.json({ error: 'Forbidden', message: 'У вас нет права изменять этот этап.' }, { status: 403 });
    }
    if (current.Project.status === 'completed') {
      return NextResponse.json({ error: 'Conflict', message: 'Заказ уже закрыт.' }, { status: 409 });
    }

    // Parse request body
    const body = await request.json();
    const { startDate, endDate, status, completedAt } = body;

    // Validate dates
    if (startDate && endDate) {
      const start = new Date(startDate);
      const end = new Date(endDate);

      if (end < start) {
        return NextResponse.json(
          {
            error: 'Validation Error',
            message: 'endDate must be greater than or equal to startDate',
          },
          { status: 400 }
        );
      }
    }

    // Validate status if provided
    if (status && !['pending', 'active', 'completed', 'blocked'].includes(status)) {
      return NextResponse.json(
        { error: 'Validation Error', message: `Invalid status: ${status}` },
        { status: 400 }
      );
    }

    // Update the stage
    if (status === 'active' || status === 'completed') await requireOrderKickoff(id);
    const updatedStage = await projects.updateStage(stageId, {
      ...(startDate && { startDate: new Date(startDate) }),
      ...(endDate && { endDate: new Date(endDate) }),
      ...(status && { status }),
      ...(completedAt && { completedAt: new Date(completedAt) }),
    });

    return NextResponse.json({ data: updatedStage });
  } catch (error) {
    return mapErrorToResponse(error, 'update project stage');
  }
}
