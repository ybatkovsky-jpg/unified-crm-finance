/**
 * Планирование задач: продолжительность и напоминания.
 *
 * Чистые функции без серверных импортов — используются и API, и UI.
 * Начало задачи — существующее поле Task.dueDate; окончание = dueDate + durationMinutes.
 */

export const TASK_DURATION_MIN_MINUTES = 1
/** Максимум 10 лет (365-дневных годов) — защита от переполнения и абсурдных значений. */
export const TASK_DURATION_MAX_MINUTES = 10 * 365 * 24 * 60
export const TASK_REMINDER_MAX_MINUTES = TASK_DURATION_MAX_MINUTES
export const DEFAULT_TASK_DURATION_MINUTES = 30
export const MAX_TASK_REMINDERS = 5

export const TASK_TIME_UNIT_OPTIONS = [
  { code: "minutes", label: "минуты", minutes: 1 },
  { code: "hours", label: "часы", minutes: 60 },
  { code: "days", label: "дни", minutes: 24 * 60 },
  { code: "weeks", label: "недели", minutes: 7 * 24 * 60 },
  { code: "months", label: "месяцы", minutes: 30 * 24 * 60 },
  { code: "years", label: "годы", minutes: 365 * 24 * 60 },
] as const

export type TaskTimeUnit = (typeof TASK_TIME_UNIT_OPTIONS)[number]["code"]

export interface TaskTimeAmountDraft {
  amount: string
  unit: TaskTimeUnit
}

function unitMinutes(unit: TaskTimeUnit): number {
  return TASK_TIME_UNIT_OPTIONS.find((option) => option.code === unit)?.minutes ?? 0
}

/**
 * Переводит «количество + единица» в минуты. Пустая строка и отрицательные
 * значения дают null. Дробное количество (например, 1.5 часа) округляется до минут.
 */
export function timeAmountToMinutes(amount: string | number, unit: TaskTimeUnit): number | null {
  const raw = typeof amount === "string" ? amount.trim().replace(",", ".") : String(amount)
  if (raw === "") return null
  const quantity = Number(raw)
  if (!Number.isFinite(quantity) || quantity < 0) return null
  const multiplier = unitMinutes(unit)
  if (!multiplier) return null
  const minutes = Math.round(quantity * multiplier)
  if (!Number.isSafeInteger(minutes) || minutes < 0) return null
  return minutes
}

/**
 * Подбирает наиболее крупную единицу, в которую количество минут делится нацело.
 * Используется для предзаполнения полей при редактировании существующей задачи.
 */
export function splitMinutesToTimeAmount(minutes: number): TaskTimeAmountDraft {
  if (!Number.isInteger(minutes) || minutes < 0) return { amount: "", unit: "minutes" }
  if (minutes === 0) return { amount: "0", unit: "minutes" }
  for (let index = TASK_TIME_UNIT_OPTIONS.length - 1; index >= 0; index--) {
    const option = TASK_TIME_UNIT_OPTIONS[index]
    if (minutes % option.minutes === 0) {
      return { amount: String(minutes / option.minutes), unit: option.code }
    }
  }
  return { amount: String(minutes), unit: "minutes" }
}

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
    value <= TASK_REMINDER_MAX_MINUTES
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
  if (minutes === 0) return "0 мин"
  const years = unitMinutes("years")
  const months = unitMinutes("months")
  const weeks = unitMinutes("weeks")
  const days = unitMinutes("days")
  if (minutes % years === 0) return `${minutes / years} г`
  if (minutes % months === 0) return `${minutes / months} мес`
  if (minutes % weeks === 0) return `${minutes / weeks} нед`
  if (minutes % days === 0) return `${minutes / days} дн`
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
