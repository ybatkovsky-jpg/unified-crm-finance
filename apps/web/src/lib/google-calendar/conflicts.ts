/**
 * Чистые функции проверки пересечений задач с занятостью.
 * Возвращают только интервалы/источник/владельца — без названий чужих событий.
 */

import { intervalsOverlap } from "@/lib/task-scheduling"
import { extractBusyIntervals, type GoogleCalendarEventResource } from "./task-event"

export type ConflictOwner = "self" | "assignee"
export type ConflictSource = "google" | "crm"

export interface TaskConflict {
  source: ConflictSource
  owner: ConflictOwner
  start: string
  end: string
}

export interface ConflictTaskCandidate {
  id: string
  dueDate: Date | null
  durationMinutes: number | null
}

/** Для старых задач без продолжительности считаем занятыми 30 минут. */
export const DEFAULT_CONFLICT_DURATION_MINUTES = 30

export function findCrmConflicts(
  candidates: ConflictTaskCandidate[],
  opts: {
    owner: ConflictOwner
    start: Date
    end: Date
    excludeTaskId?: string | null
  }
): TaskConflict[] {
  const conflicts: TaskConflict[] = []
  for (const candidate of candidates) {
    if (opts.excludeTaskId && candidate.id === opts.excludeTaskId) continue
    if (!candidate.dueDate) continue
    const start = candidate.dueDate
    const minutes = candidate.durationMinutes ?? DEFAULT_CONFLICT_DURATION_MINUTES
    const end = new Date(start.getTime() + minutes * 60_000)
    if (!intervalsOverlap(opts.start, opts.end, start, end)) continue
    conflicts.push({
      source: "crm",
      owner: opts.owner,
      start: start.toISOString(),
      end: end.toISOString(),
    })
  }
  return conflicts
}

/**
 * Занятые события из Google Календаря.
 * События, созданные самим CRM (extendedProperties.private.crmTaskId),
 * пропускаются: их покрывает проверка задач CRM и она не дублирует предупреждение.
 */
export function findGoogleBusyConflicts(
  events: GoogleCalendarEventResource[],
  opts: {
    owner: ConflictOwner
    start: Date
    end: Date
    excludeEventIds?: ReadonlySet<string>
  }
): TaskConflict[] {
  const conflicts: TaskConflict[] = []
  for (const interval of extractBusyIntervals(events)) {
    if (interval.crmTaskId) continue
    if (opts.excludeEventIds?.has(interval.id)) continue
    if (!intervalsOverlap(opts.start, opts.end, interval.start, interval.end)) continue
    conflicts.push({
      source: "google",
      owner: opts.owner,
      start: interval.start.toISOString(),
      end: interval.end.toISOString(),
    })
  }
  return conflicts
}
