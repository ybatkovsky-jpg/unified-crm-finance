/**
 * Личная интеграция Google Календаря (без RBAC-раздела: доступна любому
 * авторизованному пользователю только для своей учётной записи).
 *
 * GET    — статус подключения.
 * POST   — синхронизировать задачи текущего пользователя сейчас (ручной запуск).
 * DELETE — отключить интеграцию (события в Google остаются, токен отзывается).
 */

import { NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import {
  calendarFeed,
  disconnectGoogleCalendar,
  getGoogleCalendarStatus,
  reconcileUserTaskCalendar,
} from "@/lib/google-calendar/service"

export const dynamic = "force-dynamic"

export async function GET(request: Request): Promise<NextResponse> {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const params = new URL(request.url).searchParams
  if (params.has("start") || params.has("end")) {
    const start = new Date(params.get("start") ?? "")
    const end = new Date(params.get("end") ?? "")
    const span = end.getTime() - start.getTime()
    if (!(span > 0 && span <= 45 * 86400000)) {
      return NextResponse.json({ error: "Validation failed", message: "Недопустимый период календаря." }, { status: 400 })
    }
    return NextResponse.json(await calendarFeed(session.id, start, end), { headers: { "Cache-Control": "private, no-store" } })
  }
  return NextResponse.json({ data: await getGoogleCalendarStatus(session.id) })
}

export async function POST(): Promise<NextResponse> {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const current = await getGoogleCalendarStatus(session.id)
  if (!current.connected) {
    return NextResponse.json(
      { error: "Not connected", message: "Google Календарь не подключён." },
      { status: 400 }
    )
  }
  const result = await reconcileUserTaskCalendar(session.id)
  const data = await getGoogleCalendarStatus(session.id)
  return NextResponse.json({ data, result })
}

export async function DELETE(): Promise<NextResponse> {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  await disconnectGoogleCalendar(session.id)
  return NextResponse.json({ data: await getGoogleCalendarStatus(session.id) })
}
