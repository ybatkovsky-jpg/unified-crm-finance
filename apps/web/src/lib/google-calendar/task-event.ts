/**
 * Преобразование задачи CRM в событие Google Календаря и обратно (busy-интервалы).
 * Чистые функции — покрываются unit-тестами без сети.
 */

import { normalizeReminderOffsets, taskWindow } from "@/lib/task-scheduling"

/** Google Calendar API принимает overrides.minutes только в диапазоне 0..40320 (4 недели). */
export const GOOGLE_CALENDAR_MAX_REMINDER_MINUTES = 40_320

export interface TaskEventSource {
  id: string
  title: string
  description: string | null
  dueDate: Date | null
  durationMinutes: number | null
  reminderOffsets: number[]
}

export interface GoogleCalendarEventDateTime {
  dateTime?: string
  date?: string
  timeZone?: string
}

/** Подмножество ресурса Event, которое нужно для синхронизации и проверки занятости. */
export interface GoogleCalendarEventResource {
  id?: string
  status?: string
  summary?: string
  transparency?: string
  start?: GoogleCalendarEventDateTime
  end?: GoogleCalendarEventDateTime
  extendedProperties?: { private?: Record<string, string> | null } | null
}

export interface GoogleEventReminderOverride {
  method: "popup"
  minutes: number
}

export interface GoogleEventPayload {
  summary: string
  description?: string
  start: { dateTime: string }
  end: { dateTime: string }
  reminders: { useDefault: false; overrides: GoogleEventReminderOverride[] }
  extendedProperties: { private: { crmTaskId: string } }
  source?: { title: string; url: string }
}

/**
 * Собирает тело события для events.insert / events.patch.
 * Возвращает null, если задача не является timed-событием (нет даты/длительности).
 */
export function buildGoogleTaskEvent(
  task: TaskEventSource,
  opts: { appOrigin?: string | null } = {}
): GoogleEventPayload | null {
  const window = taskWindow(task.dueDate, task.durationMinutes)
  if (!window) return null

  const origin = opts.appOrigin?.trim().replace(/\/+$/, "")
  const descriptionParts: string[] = []
  if (task.description?.trim()) descriptionParts.push(task.description.trim())
  if (origin) descriptionParts.push(`Задача в CRM: ${origin}/tasks#task-${encodeURIComponent(task.id)}`)

  const overrides: GoogleEventReminderOverride[] = normalizeReminderOffsets(task.reminderOffsets)
    .filter((minutes) => minutes <= GOOGLE_CALENDAR_MAX_REMINDER_MINUTES)
    .slice(0, 5)
    .map((minutes) => ({ method: "popup", minutes }))

  return {
    summary: task.title,
    ...(descriptionParts.length > 0 ? { description: descriptionParts.join("\n\n") } : {}),
    start: { dateTime: window.start.toISOString() },
    end: { dateTime: window.end.toISOString() },
    reminders: { useDefault: false, overrides },
    extendedProperties: { private: { crmTaskId: task.id } },
    ...(origin
      ? {
          source: {
            title: "CRM ПРО Мебель",
            url: `${origin}/tasks#task-${encodeURIComponent(task.id)}`,
          },
        }
      : {}),
  }
}

export interface BusyInterval {
  id: string
  start: Date
  end: Date
  crmTaskId?: string
}

/**
 * Оставляет только реально занятые timed-события:
 * отменённые, прозрачные (free) и all-day события не считаются конфликтом.
 */
export function extractBusyIntervals(events: GoogleCalendarEventResource[]): BusyInterval[] {
  const intervals: BusyInterval[] = []
  for (const event of events) {
    if (!event.id) continue
    if (event.status === "cancelled" || event.transparency === "transparent") continue
    const startValue = event.start?.dateTime
    const endValue = event.end?.dateTime
    if (!startValue || !endValue) continue
    const start = new Date(startValue)
    const end = new Date(endValue)
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) continue
    intervals.push({
      id: event.id,
      start,
      end,
      crmTaskId: event.extendedProperties?.private?.crmTaskId,
    })
  }
  return intervals
}
