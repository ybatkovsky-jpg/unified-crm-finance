/**
 * Напоминания о задачах внутри CRM.
 *
 * Ленивая материализация при чтении уведомлений (GET /api/notifications):
 * для активных задач пользователя, у которых наступило время напоминания,
 * создаётся уведомление с идемпотентным dedupeKey (задача + dueDate + offset).
 * Те же offset-ы уходят в Google Календарь как popup-напоминания события.
 */

import { prisma } from "@/lib/db/prisma"
import { notify } from "./events"
import { learningModuleEnabled } from "@/lib/auth/pilot-scope"

/** После dueDate + 24ч пропущенные напоминания уже не создаём (остаётся просрочка). */
export const TASK_REMINDER_GRACE_MS = 24 * 60 * 60 * 1000

export interface ReminderTaskSource {
  id: string
  title: string
  dueDate: Date | null
  reminderOffsets: number[]
}

export interface DueTaskReminder {
  dedupeKey: string
  taskId: string
  offsetMinutes: number
  title: string
  message: string
}

function remainingText(remainingMs: number, learning: boolean): string {
  if (learning && remainingMs <= 0) return "срок обучения наступил"
  const prefix = learning ? "до окончания срока обучения осталось" : "начнётся через"
  if (remainingMs <= 0) return "запланированное время уже наступило"
  const totalMinutes = Math.max(1, Math.ceil(remainingMs / 60_000))
  if (totalMinutes < 60) return `${prefix} ${totalMinutes} мин`
  const hours = Math.floor(totalMinutes / 60)
  const minutes = totalMinutes % 60
  return `${prefix} ${hours} ч${minutes ? ` ${minutes} мин` : ""}`
}

/** Чистая функция: какие напоминания пора показать пользователю в момент now. */
export function collectDueTaskReminders(
  tasks: ReminderTaskSource[],
  now: Date
): DueTaskReminder[] {
  const nowMs = now.getTime()
  const due: DueTaskReminder[] = []
  for (const task of tasks) {
    if (!task.dueDate) continue
    const dueMs = task.dueDate.getTime()
    if (!Number.isFinite(dueMs)) continue
    if (nowMs > dueMs + TASK_REMINDER_GRACE_MS) continue

    for (const offsetMinutes of new Set(task.reminderOffsets)) {
      if (!Number.isInteger(offsetMinutes) || offsetMinutes < 0) continue
      const triggerAt = dueMs - offsetMinutes * 60_000
      if (nowMs < triggerAt) continue
      due.push({
        dedupeKey: `task_reminder:${task.id}:${dueMs}:${offsetMinutes}`,
        taskId: task.id,
        offsetMinutes,
        title: "Напоминание о задаче",
        message: `«${task.title}» ${remainingText(dueMs - nowMs, task.id.startsWith("learning:"))}`,
      })
    }
  }
  return due.sort((a, b) => a.dedupeKey.localeCompare(b.dedupeKey))
}

/** Создаёт недостающие уведомления-напоминания для пользователя. Возвращает число новых. */
export async function materializeTaskReminders(
  userId: string,
  now: Date = new Date()
): Promise<number> {
  const tasks = await prisma.task.findMany({
    where: {
      assigneeId: userId,
      deletedAt: null,
      status: { in: ["todo", "in_progress"] },
      dueDate: { not: null },
      // REL-03-FIX-01: при выключенном LMS не создаём новые напоминания об обучении.
      ...(learningModuleEnabled() ? {} : { NOT: { id: { startsWith: "learning:" } } }),
    },
    select: { id: true, title: true, dueDate: true, reminderOffsets: true },
  })
  const due = collectDueTaskReminders(tasks, now)
  if (due.length === 0) return 0

  // В отличие от notify(), проверяем dedupeKey и среди прочитанных:
  // напоминание должно сработать один раз для конкретного dueDate и offset.
  const existing = await prisma.notification.findMany({
    where: { userId, dedupeKey: { in: due.map((item) => item.dedupeKey) } },
    select: { dedupeKey: true },
  })
  const already = new Set(existing.map((item) => item.dedupeKey).filter(Boolean))

  let created = 0
  for (const reminder of due) {
    if (already.has(reminder.dedupeKey)) continue
    await notify({
      userId,
      type: "task_reminder",
      title: reminder.title,
      message: reminder.message,
      level: "warning",
      link: reminder.taskId.startsWith("learning:") ? "/learning" : `/tasks#task-${encodeURIComponent(reminder.taskId)}`,
      dedupeKey: reminder.dedupeKey,
    })
    created += 1
  }
  return created
}
