/**
 * Планирование задач: продолжительность и напоминания.
 *
 * Чистые функции без серверных импортов — используются и API, и UI.
 * Начало задачи — существующее поле Task.dueDate; окончание = dueDate + durationMinutes.
 */

export const TASK_DURATION_MIN_MINUTES = 5
export const TASK_DURATION_MAX_MINUTES = 24 * 60
export const DEFAULT_TASK_DURATION_MINUTES = 30
export const MAX_TASK_REMINDERS = 5

export const TASK_DURATION_OPTIONS = [
  { minutes: 15, label: "15 минут" },
  { minutes: 30, label: "30 минут" },
  { minutes: 45, label: "45 минут" },
  { minutes: 60, label: "1 час" },
  { minutes: 90, label: "1 час 30 минут" },
  { minutes: 120, label: "2 часа" },
  { minutes: 180, label: "3 часа" },
  { minutes: 240, label: "4 часа" },
  { minutes: 480, label: "8 часов" },
] as const

export const TASK_REMINDER_OPTIONS = [
  { minutes: 1440, label: "За 1 день" },
  { minutes: 120, label: "За 2 часа" },
  { minutes: 60, label: "За 1 час" },
  { minutes: 30, label: "За 30 минут" },
  { minutes: 15, label: "За 15 минут" },
] as const

export function isValidTaskDurationMinutes(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= TASK_DURATION_MIN_MINUTES &&
    value <= TASK_DURATION_MAX_MINUTES
  )
}

export function isValidTaskReminderOffset(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 28 * 24 * 60
  )
}

/**
 * Проверяет поля планирования из тела запроса/репозитория.
 * Возвращает текст ошибки или null. undefined означает «поле не передано».
 */
export function validateTaskScheduleFields(fields: {
  durationMinutes?: unknown
  reminderOffsets?: unknown
}): string | null {
  if (
    fields.durationMinutes !== undefined &&
    fields.durationMinutes !== null &&
    !isValidTaskDurationMinutes(fields.durationMinutes)
  ) {
    return `Продолжительность задачи должна быть целым числом минут от ${TASK_DURATION_MIN_MINUTES} до ${TASK_DURATION_MAX_MINUTES}.`
  }

  if (fields.reminderOffsets !== undefined) {
    if (!Array.isArray(fields.reminderOffsets)) {
      return "Некорректный список напоминаний."
    }
    if (fields.reminderOffsets.length > MAX_TASK_REMINDERS) {
      return `Можно выбрать не более ${MAX_TASK_REMINDERS} напоминаний.`
    }
    if (fields.reminderOffsets.some((value) => !isValidTaskReminderOffset(value))) {
      return "Некорректное время напоминания."
    }
    if (new Set(fields.reminderOffsets).size !== fields.reminderOffsets.length) {
      return "Напоминания не должны повторяться."
    }
  }

  return null
}

/** Нормализованный (по убыванию, без повторов) список напоминаний. */
export function normalizeReminderOffsets(offsets: readonly number[] | null | undefined): number[] {
  if (!offsets?.length) return []
  return [...new Set(offsets)].sort((a, b) => b - a)
}

/** Компактная подпись продолжительности для списков задач. */
export function formatTaskDuration(minutes: number | null | undefined): string {
  if (minutes === null || minutes === undefined) return "—"
  if (minutes < 60) return `${minutes} мин`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest ? `${hours} ч ${rest} мин` : `${hours} ч`
}

/** ISO-начало задачи по локальным дате и времени браузера (как в существующих формах). */
export function taskStartIso(dueDate: string, dueTime: string): string | null {
  if (!dueDate) return null
  const time = dueTime || "23:59"
  const date = new Date(`${dueDate}T${time}:00`)
  return Number.isFinite(date.getTime()) ? date.toISOString() : null
}

/** Значение для <input type="date"> из ISO/Date в локальном часовом поясе. */
export function toLocalDateInput(value: string | Date | null | undefined): string {
  if (!value) return ""
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/** Значение для <input type="time"> из ISO/Date в локальном часовом поясе. */
export function toLocalTimeInput(value: string | Date | null | undefined): string {
  if (!value) return ""
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return ""
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Конец интервала задачи или null, если задача не является timed-событием. */
export function taskWindow(
  dueDate: string | Date | null | undefined,
  durationMinutes: number | null | undefined
): { start: Date; end: Date } | null {
  if (!dueDate || durationMinutes === null || durationMinutes === undefined) return null
  if (!isValidTaskDurationMinutes(durationMinutes)) return null
  const start = dueDate instanceof Date ? dueDate : new Date(dueDate)
  if (!Number.isFinite(start.getTime())) return null
  return { start, end: new Date(start.getTime() + durationMinutes * 60_000) }
}

/** Пересечение полуоткрытых интервалов [aStart, aEnd) и [bStart, bEnd). */
export function intervalsOverlap(
  aStart: Date,
  aEnd: Date,
  bStart: Date,
  bEnd: Date
): boolean {
  return aStart.getTime() < bEnd.getTime() && bStart.getTime() < aEnd.getTime()
}
