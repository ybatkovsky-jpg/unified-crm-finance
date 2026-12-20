/**
 * Сервис личного Google Календаря:
 *  - хранение OAuth-подключения (refresh token зашифрован);
 *  - односторонняя синхронизация задач CRM → события Google Календаря исполнителя;
 *  - проверка занятости времени (Google + задачи CRM) для предупреждений.
 *
 * Синхронизация идёт по модели desired-state: пересобираем набор активных
 * timed-задач пользователя и приводим события/маппинги к нему. Это устойчиво
 * к изменению темы/времени/исполнителя, удалению и повторным попыткам.
 */

import { randomUUID } from "node:crypto"
import { prisma } from "@/lib/db/prisma"
import { decryptSecret, encryptSecret } from "./crypto"
import {
  hasGoogleCalendarEventsScope,
  isGoogleCalendarConfigured,
} from "./config"
import {
  GoogleOAuthError,
  exchangeGoogleCode,
  fetchGoogleUserInfo,
  refreshGoogleAccessToken,
  revokeGoogleToken,
} from "./oauth"
import {
  GoogleCalendarApiError,
  deleteGoogleCalendarEvent,
  insertGoogleCalendarEvent,
  listGoogleCalendarEvents,
  patchGoogleCalendarEvent,
} from "./api"
import { buildGoogleTaskEvent } from "./task-event"
import { TASK_DURATION_MAX_MINUTES, taskWindow } from "@/lib/task-scheduling"
import {
  findCrmConflicts,
  findGoogleBusyConflicts,
  type ConflictOwner,
  type TaskConflict,
} from "./conflicts"

const ERROR_TEXT_LIMIT = 500

export interface GoogleCalendarStatus {
  configured: boolean
  connected: boolean
  googleEmail: string | null
  status: string | null
  lastError: string | null
  lastSyncedAt: string | null
}

export interface CalendarReconcileResult {
  skipped: boolean
  created: number
  updated: number
  removed: number
  failed: number
  error?: string
}

function emptyResult(skipped: boolean, error?: string): CalendarReconcileResult {
  return { skipped, created: 0, updated: 0, removed: 0, failed: error ? 1 : 0, error }
}

function errorText(error: unknown): string {
  if (error instanceof GoogleOAuthError) return `${error.code}: ${error.message}`
  if (error instanceof GoogleCalendarApiError) return `HTTP ${error.status}: ${error.message}`
  return error instanceof Error ? error.message : "Unknown error"
}

function authFailureText(): string {
  return "Доступ к Google Календарю отсутствует или отозван. Подключите календарь заново и разрешите доступ к событиям."
}

function isAuthFailure(error: unknown): boolean {
  return error instanceof GoogleCalendarApiError && error.status === 401
}

/** 403 «insufficient authentication scopes» тоже требует повторного согласия пользователя. */
function requiresReauth(error: unknown): boolean {
  return (
    isAuthFailure(error) ||
    (error instanceof GoogleCalendarApiError &&
      error.status === 403 &&
      (error.reason === "insufficientPermissions" ||
        /insufficient authentication scopes/i.test(error.message)))
  )
}

async function saveConnectionError(
  userId: string,
  message: string,
  needsReauth = false
): Promise<void> {
  try {
    await prisma.googleCalendarConnection.updateMany({
      where: { userId },
      data: {
        lastError: message.slice(0, ERROR_TEXT_LIMIT),
        ...(needsReauth ? { status: "needs_reauth" } : {}),
        updatedAt: new Date(),
      },
    })
  } catch (error) {
    console.error("[google-calendar] failed to persist connection error", { userId }, errorText(error))
  }
}

export async function getGoogleCalendarStatus(userId: string): Promise<GoogleCalendarStatus> {
  const connection = await prisma.googleCalendarConnection.findUnique({
    where: { userId },
    select: { googleEmail: true, status: true, scope: true, lastError: true, lastSyncedAt: true },
  })
  const missingScope = Boolean(connection && !hasGoogleCalendarEventsScope(connection.scope))
  return {
    configured: isGoogleCalendarConfigured(),
    connected: Boolean(connection),
    googleEmail: connection?.googleEmail ?? null,
    status: missingScope ? "needs_reauth" : connection?.status ?? null,
    lastError: missingScope ? authFailureText() : connection?.lastError ?? null,
    lastSyncedAt: connection?.lastSyncedAt?.toISOString() ?? null,
  }
}

/** Завершает OAuth: обменивает code, сохраняет refresh token и профиль Google. */
export async function completeGoogleCalendarConnection(input: {
  userId: string
  code: string
  redirectUri: string
}): Promise<{ googleEmail: string }> {
  const tokens = await exchangeGoogleCode({ code: input.code, redirectUri: input.redirectUri })
  const existing = await prisma.googleCalendarConnection.findUnique({
    where: { userId: input.userId },
    select: { refreshTokenEnc: true },
  })
  if (!tokens.refresh_token && !existing?.refreshTokenEnc) {
    throw new GoogleOAuthError(
      "refresh_token_missing",
      "Google не выдал refresh token. Повторите подключение, разрешив доступ к календарю."
    )
  }
  if (!hasGoogleCalendarEventsScope(tokens.scope)) {
    // Пользователь мог снять галочку разрешения на календарь. Не сохраняем
    // такой токен (и не ломаем существующее рабочее подключение).
    if (tokens.refresh_token) await revokeGoogleToken(tokens.refresh_token)
    throw new GoogleOAuthError(
      "calendar_scope_missing",
      "Google не выдал разрешение на доступ к событиям календаря.",
    )
  }
  const info = await fetchGoogleUserInfo(tokens.access_token)
  const refreshTokenEnc = tokens.refresh_token
    ? encryptSecret(tokens.refresh_token)
    : existing!.refreshTokenEnc
  const now = new Date()

  await prisma.googleCalendarConnection.upsert({
    where: { userId: input.userId },
    create: {
      id: randomUUID(),
      userId: input.userId,
      googleEmail: info.email,
      refreshTokenEnc,
      scope: tokens.scope ?? null,
      status: "connected",
      lastError: null,
      updatedAt: now,
    },
    update: {
      googleEmail: info.email,
      refreshTokenEnc,
      scope: tokens.scope ?? null,
      status: "connected",
      lastError: null,
      updatedAt: now,
    },
  })
  return { googleEmail: info.email }
}

/** Отключает интеграцию: отзывает токен (best-effort), запись подключения удаляет. */
export async function disconnectGoogleCalendar(userId: string): Promise<boolean> {
  const connection = await prisma.googleCalendarConnection.findUnique({ where: { userId } })
  if (!connection) return false
  try {
    await revokeGoogleToken(decryptSecret(connection.refreshTokenEnc))
  } catch (error) {
    console.warn("[google-calendar] token revoke failed", { userId }, errorText(error))
  }
  await prisma.googleCalendarConnection.deleteMany({ where: { userId } })
  return true
}

/** Получает access token по refresh token; помечает needs_reauth при invalid_grant. */
async function getAccessToken(connection: {
  userId: string
  refreshTokenEnc: string
  status: string
}): Promise<string> {
  let refreshToken: string
  try {
    refreshToken = decryptSecret(connection.refreshTokenEnc)
  } catch (error) {
    await saveConnectionError(connection.userId, authFailureText(), true)
    throw new GoogleOAuthError("token_decrypt_failed", "Stored Google refresh token cannot be decrypted")
  }
  try {
    const tokens = await refreshGoogleAccessToken(refreshToken)
    return tokens.access_token
  } catch (error) {
    if (error instanceof GoogleOAuthError) {
      const needsReauth = error.code === "invalid_grant"
      await saveConnectionError(
        connection.userId,
        needsReauth ? authFailureText() : "Не удалось обновить доступ к Google Календарю. Попробуйте позже.",
        needsReauth
      )
    } else {
      await saveConnectionError(
        connection.userId,
        "Не удалось обновить доступ к Google Календарю. Попробуйте позже."
      )
    }
    throw error
  }
}

const reconcileQueues = new Map<string, Promise<unknown>>()

/**
 * Приводит Google Календарь пользователя к желаемому состоянию (сериализовано
 * в рамках процесса, чтобы параллельные запросы не создавали дубли событий).
 */
export async function reconcileUserTaskCalendar(userId: string): Promise<CalendarReconcileResult> {
  const previous = reconcileQueues.get(userId) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(() => reconcileUserTaskCalendarNow(userId))
  reconcileQueues.set(userId, current)
  try {
    return await current
  } finally {
    if (reconcileQueues.get(userId) === current) reconcileQueues.delete(userId)
  }
}

async function reconcileUserTaskCalendarNow(userId: string): Promise<CalendarReconcileResult> {
  const connection = await prisma.googleCalendarConnection.findUnique({ where: { userId } })
  if (!connection) return emptyResult(true)
  if (connection.status === "needs_reauth") {
    return emptyResult(true, "Требуется повторное подключение Google Календаря.")
  }
  if (!hasGoogleCalendarEventsScope(connection.scope)) {
    await saveConnectionError(userId, authFailureText(), true)
    return emptyResult(true, authFailureText())
  }

  let accessToken: string
  try {
    accessToken = await getAccessToken(connection)
  } catch (error) {
    return emptyResult(false, errorText(error))
  }

  const now = new Date()
  const appOrigin = process.env.APP_URL?.trim() || null
  const tasks = await prisma.task.findMany({
    where: {
      assigneeId: userId,
      deletedAt: null,
      status: { in: ["todo", "in_progress"] },
      dueDate: { not: null },
      durationMinutes: { not: null },
    },
    select: {
      id: true,
      title: true,
      description: true,
      dueDate: true,
      durationMinutes: true,
      reminderOffsets: true,
    },
  })

  const desired = new Map<string, (typeof tasks)[number]>()
  for (const task of tasks) {
    if (buildGoogleTaskEvent(task, { appOrigin })) desired.set(task.id, task)
  }

  const mappings = await prisma.taskCalendarEvent.findMany({ where: { userId } })
  const mappedTaskIds = new Set<string>()
  let created = 0
  let updated = 0
  let removed = 0
  let failed = 0
  let lastError: string | null = null
  let authFailed = false

  const fail = (taskId: string, action: string, error: unknown) => {
    failed += 1
    lastError = errorText(error)
    console.error("[google-calendar] task sync failed", { userId, taskId, action }, lastError)
  }

  for (const mapping of mappings) {
    const task = desired.get(mapping.taskId)
    if (!task) {
      try {
        await deleteGoogleCalendarEvent(accessToken, mapping.googleEventId, mapping.calendarId)
        await prisma.taskCalendarEvent.deleteMany({ where: { id: mapping.id } })
        removed += 1
      } catch (error) {
        if (requiresReauth(error)) {
          authFailed = true
          lastError = authFailureText()
          break
        }
        // Если удалить не удалось, маппинг остаётся до следующей попытки.
        fail(mapping.taskId, "delete", error)
      }
      continue
    }

    const payload = buildGoogleTaskEvent(task, { appOrigin })
    const window = taskWindow(task.dueDate, task.durationMinutes)
    if (!payload || !window) continue
    try {
      await patchGoogleCalendarEvent(accessToken, mapping.googleEventId, payload, mapping.calendarId)
      await prisma.taskCalendarEvent.update({
        where: { id: mapping.id },
        data: { eventStart: window.start, eventEnd: window.end, updatedAt: now },
      })
      mappedTaskIds.add(task.id)
      updated += 1
    } catch (error) {
      if (error instanceof GoogleCalendarApiError && (error.status === 404 || error.status === 410)) {
        // Событие удалили в Google вручную — пересоздадим ниже.
        await prisma.taskCalendarEvent.deleteMany({ where: { id: mapping.id } }).catch(() => undefined)
      } else if (requiresReauth(error)) {
        authFailed = true
        lastError = authFailureText()
        break
      } else {
        fail(task.id, "patch", error)
        mappedTaskIds.add(task.id)
      }
    }
  }

  if (!authFailed) {
    for (const task of desired.values()) {
      if (mappedTaskIds.has(task.id)) continue
      const payload = buildGoogleTaskEvent(task, { appOrigin })
      const window = taskWindow(task.dueDate, task.durationMinutes)
      if (!payload || !window) continue
      try {
        const googleEventId = await insertGoogleCalendarEvent(accessToken, payload, connection.calendarId)
        try {
          await prisma.taskCalendarEvent.create({
            data: {
              id: randomUUID(),
              taskId: task.id,
              userId,
              googleEventId,
              calendarId: connection.calendarId,
              eventStart: window.start,
              eventEnd: window.end,
              updatedAt: now,
            },
          })
        } catch (dbError) {
          // Компенсация: если маппинг не сохранился, убираем только что созданное событие.
          await deleteGoogleCalendarEvent(accessToken, googleEventId, connection.calendarId).catch(
            () => undefined
          )
          throw dbError
        }
        created += 1
      } catch (error) {
        if (requiresReauth(error)) {
          authFailed = true
          lastError = authFailureText()
          break
        }
        fail(task.id, "insert", error)
      }
    }
  }

  const syncedCleanly = !authFailed && failed === 0
  await prisma.googleCalendarConnection
    .update({
      where: { userId },
      data: authFailed
        ? { status: "needs_reauth", lastError: lastError?.slice(0, ERROR_TEXT_LIMIT), updatedAt: now }
        : {
            status: "connected",
            lastError: failed > 0 ? lastError?.slice(0, ERROR_TEXT_LIMIT) : null,
            ...(syncedCleanly ? { lastSyncedAt: now } : {}),
            updatedAt: now,
          },
    })
    .catch((error: unknown) => {
      console.error("[google-calendar] failed to save sync state", { userId }, errorText(error))
    })

  return {
    skipped: false,
    created,
    updated,
    removed,
    failed: authFailed ? Math.max(failed, 1) : failed,
    ...(lastError ? { error: lastError } : {}),
  }
}

export interface ConflictCheckInput {
  actorId: string
  start: Date
  durationMinutes: number
  assigneeId?: string | null
  projectId?: string | null
  excludeTaskId?: string | null
}

export interface ConflictCheckResult {
  conflicts: TaskConflict[]
}

/**
 * Проверяет занятость текущего пользователя и (если задан) исполнителя.
 * Никогда не блокирует создание задачи: только возвращает найденные пересечения.
 */
export async function findTaskConflicts(input: ConflictCheckInput): Promise<ConflictCheckResult> {
  const end = new Date(input.start.getTime() + input.durationMinutes * 60_000)
  const owners: Array<{ id: string; owner: ConflictOwner }> = [
    { id: input.actorId, owner: "self" },
  ]
  if (input.assigneeId && input.assigneeId !== input.actorId) {
    owners.push({ id: input.assigneeId, owner: "assignee" })
  }

  const conflicts: TaskConflict[] = []
  let excludedEventIds = new Set<string>()
  if (input.excludeTaskId) {
    const excludeMappings = await prisma.taskCalendarEvent.findMany({
      where: { taskId: input.excludeTaskId },
      select: { googleEventId: true },
    })
    excludedEventIds = new Set(excludeMappings.map((mapping) => mapping.googleEventId))
  }

  for (const { id: userId, owner } of owners) {
    const candidates = await prisma.task.findMany({
      where: {
        assigneeId: userId,
        deletedAt: null,
        status: { in: ["todo", "in_progress"] },
        dueDate: {
          not: null,
          gte: new Date(input.start.getTime() - TASK_DURATION_MAX_MINUTES * 60_000),
          lt: end,
        },
      },
      select: { id: true, dueDate: true, durationMinutes: true },
    })
    conflicts.push(
      ...findCrmConflicts(candidates, {
        owner,
        start: input.start,
        end,
        excludeTaskId: input.excludeTaskId,
      })
    )

    try {
      const connection = await prisma.googleCalendarConnection.findUnique({
        where: { userId },
        select: {
          userId: true,
          refreshTokenEnc: true,
          status: true,
          scope: true,
          calendarId: true,
        },
      })
      if (
        !connection ||
        connection.status === "needs_reauth" ||
        !hasGoogleCalendarEventsScope(connection.scope)
      ) {
        continue
      }
      const accessToken = await getAccessToken(connection)
      const events = await listGoogleCalendarEvents(
        accessToken,
        input.start,
        end,
        connection.calendarId
      )
      conflicts.push(
        ...findGoogleBusyConflicts(events, {
          owner,
          start: input.start,
          end,
          excludeEventIds: excludedEventIds,
        })
      )
    } catch (error) {
      // Проверка занятости — вспомогательная: сбой Google не должен ломать создание задачи.
      if (requiresReauth(error)) await saveConnectionError(userId, authFailureText(), true)
      console.warn("[google-calendar] conflict check skipped", { userId, owner }, errorText(error))
    }
  }

  conflicts.sort((a, b) => new Date(a.start).getTime() - new Date(b.start).getTime())
  return { conflicts }
}

/** Display only the current user's own tasks and primary Google calendar. */
export async function calendarFeed(userId: string, start: Date, end: Date) {
  const tasks = await prisma.task.findMany({
    where: {
      assigneeId: userId, deletedAt: null, status: { in: ["todo", "in_progress"] },
      dueDate: { gte: new Date(start.getTime() - TASK_DURATION_MAX_MINUTES * 60000), lt: end },
    },
    select: { id: true, title: true, type: true, dueDate: true, durationMinutes: true, orgStageId: true },
  })
  const local = tasks.flatMap(task => {
    if (!task.dueDate) return []
    const finish = new Date(task.dueDate.getTime() + (task.durationMinutes ?? 0) * 60000)
    if (task.dueDate < start && finish <= start) return []
    return [{
      id: task.id, title: task.title, start: task.dueDate.toISOString(),
      end: task.durationMinutes ? finish.toISOString() : undefined,
      sourceKind: task.orgStageId ? "project" : task.type === "org" ? "org" : "crm",
    }]
  })
  const connection = await prisma.googleCalendarConnection.findUnique({ where: { userId } })
  if (!connection || connection.status === "needs_reauth" || !hasGoogleCalendarEventsScope(connection.scope)) {
    return { events: local, unavailable: Boolean(connection) }
  }
  try {
    const token = await getAccessToken(connection)
    const external = await listGoogleCalendarEvents(token, start, end, connection.calendarId)
    const ids = new Set(local.map(task => task.id))
    const google = external.flatMap(event => {
      const from = event.start?.dateTime ?? event.start?.date
      const linked = event.extendedProperties?.private?.crmTaskId
      if (!from || event.status === "cancelled" || (linked && ids.has(linked))) return []
      return [{
        title: event.summary || "Занято", start: from, end: event.end?.dateTime ?? event.end?.date,
        allDay: Boolean(event.start?.date), sourceKind: "google",
      }]
    })
    return { events: [...local, ...google], unavailable: false }
  } catch {
    return { events: local, unavailable: true }
  }
}
