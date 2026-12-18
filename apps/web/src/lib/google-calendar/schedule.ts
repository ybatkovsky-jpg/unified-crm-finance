/**
 * Отложенный (после ответа) запуск синхронизации с Google Календарём.
 * Задача/ответ не должны падать или ждать Google: это побочный эффект.
 */

import { after } from "next/server"
import { reconcileUserTaskCalendar } from "./service"

export function scheduleCalendarReconcileForUsers(
  userIds: Array<string | null | undefined>
): void {
  const ids = [...new Set(userIds.filter((id): id is string => typeof id === "string" && id.length > 0))]
  if (ids.length === 0) return

  const run = async () => {
    for (const userId of ids) {
      try {
        const result = await reconcileUserTaskCalendar(userId)
        if (result.failed > 0) {
          console.error("[google-calendar] scheduled sync completed with errors", {
            userId,
            failed: result.failed,
          })
        }
      } catch (error) {
        console.error(
          "[google-calendar] scheduled sync failed",
          { userId },
          error instanceof Error ? error.message : error
        )
      }
    }
  }

  try {
    after(run)
  } catch {
    // Явный fallback для контекстов без after(); например, ручной вызов вне route handler.
    void run()
  }
}
