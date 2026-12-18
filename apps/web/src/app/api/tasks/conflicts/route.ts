/**
 * POST /api/tasks/conflicts — предупреждение о занятости времени.
 *
 * Тело: { start: ISO, durationMinutes, assigneeId?, projectId?, excludeTaskId? }.
 * Никогда не блокирует создание: только возвращает найденные пересечения
 * (Google Календарь текущего пользователя/исполнителя + активные задачи CRM).
 */

import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { requireSectionAccess } from "@/lib/auth/permissions"
import { validateTaskAssignment } from "@/lib/auth/task-scope"
import { isValidTaskDurationMinutes } from "@/lib/task-scheduling"
import { findTaskConflicts } from "@/lib/google-calendar/service"

export async function POST(request: NextRequest): Promise<NextResponse> {
  try {
    const session = await getSession()
    if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    const denied = requireSectionAccess(session, "tasks")
    if (denied) return denied

    const body = await request.json().catch(() => null)
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Validation failed" }, { status: 400 })
    }
    const data = body as Record<string, unknown>

    if (typeof data.start !== "string") {
      return NextResponse.json({ error: "Validation failed", message: "start is required" }, { status: 400 })
    }
    const start = new Date(data.start)
    if (!Number.isFinite(start.getTime())) {
      return NextResponse.json({ error: "Validation failed", message: "start is invalid" }, { status: 400 })
    }
    if (!isValidTaskDurationMinutes(data.durationMinutes)) {
      return NextResponse.json(
        { error: "Validation failed", message: "durationMinutes is invalid" },
        { status: 400 }
      )
    }

    const assigneeId =
      typeof data.assigneeId === "string" && data.assigneeId.trim() ? data.assigneeId : undefined
    const projectId =
      typeof data.projectId === "string" && data.projectId.trim() ? data.projectId : undefined
    const excludeTaskId =
      typeof data.excludeTaskId === "string" && data.excludeTaskId.trim()
        ? data.excludeTaskId
        : undefined

    // Проверять чужой календарь можно только если этому пользователю можно
    // назначать задачи (директор/админ или руководитель проекта — участнику).
    if (assigneeId && assigneeId !== session.id) {
      const assignmentDenied = await validateTaskAssignment(
        session,
        { projectId: projectId ?? null },
        assigneeId
      )
      if (assignmentDenied) return assignmentDenied
    }

    const result = await findTaskConflicts({
      actorId: session.id,
      start,
      durationMinutes: data.durationMinutes,
      assigneeId,
      excludeTaskId,
    })
    return NextResponse.json({ data: result })
  } catch (error) {
    console.error("Failed to check task conflicts:", error)
    return NextResponse.json(
      { error: "Failed to check task conflicts", message: error instanceof Error ? error.message : "Unknown error" },
      { status: 500 }
    )
  }
}
