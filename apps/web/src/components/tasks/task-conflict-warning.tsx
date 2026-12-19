"use client"

/**
 * Предупреждение о пересечении времени с событиями Google Календаря или
 * активными задачами CRM. Только информирует — не блокирует сохранение.
 */

import { useEffect, useMemo, useState } from "react"
import { AlertTriangle, Loader2 } from "lucide-react"
import {
  ApiClientError,
  checkTaskConflicts,
  type TaskConflict,
} from "@/lib/api/tasks"

interface ConflictCheckProps {
  start: string | null
  durationMinutes: number
  assigneeId?: string
  projectId?: string
  excludeTaskId?: string
}

export function useTaskConflicts({
  start,
  durationMinutes,
  assigneeId,
  projectId,
  excludeTaskId,
}: ConflictCheckProps): { conflicts: TaskConflict[]; loading: boolean; error: string | null } {
  const [conflicts, setConflicts] = useState<TaskConflict[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    if (!start || !Number.isFinite(durationMinutes) || durationMinutes <= 0) {
      setConflicts([])
      setLoading(false)
      setError(null)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    setError(null)
    const timer = setTimeout(async () => {
      try {
        const response = await checkTaskConflicts({
          start,
          durationMinutes,
          assigneeId: assigneeId || undefined,
          projectId: projectId || undefined,
          excludeTaskId: excludeTaskId || undefined,
        })
        if (!controller.signal.aborted) setConflicts(response.data.conflicts)
      } catch (err) {
        if (!controller.signal.aborted) {
          setConflicts([])
          // 403 означает, что проверять чужой календарь нельзя (и назначить
          // задачу этому сотруднику, скорее всего, тоже). Не показываем шум.
          if (err instanceof ApiClientError && err.statusCode === 403) setError(null)
          else setError(err instanceof ApiClientError ? err.message : "Не удалось проверить занятость времени.")
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 350)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [start, durationMinutes, assigneeId, projectId, excludeTaskId])

  return { conflicts, loading, error }
}

function formatConflictRange(startIso: string, endIso: string): string {
  const start = new Date(startIso)
  const end = new Date(endIso)
  const sameDay =
    start.getFullYear() === end.getFullYear() &&
    start.getMonth() === end.getMonth() &&
    start.getDate() === end.getDate()
  const dateLabel = start.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })
  const startTime = start.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
  const endTime = end.toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" })
  if (sameDay) return `${dateLabel}, ${startTime}–${endTime}`
  const endDate = end.toLocaleDateString("ru-RU", { day: "2-digit", month: "2-digit" })
  return `${dateLabel}, ${startTime} – ${endDate}, ${endTime}`
}

export function TaskConflictWarning(props: ConflictCheckProps) {
  const { conflicts, loading, error } = useTaskConflicts(props)
  const sorted = useMemo(
    () =>
      [...conflicts].sort(
        (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()
      ),
    [conflicts]
  )

  if (!props.start) return null
  if (error) {
    return (
      <p className="text-xs text-muted-foreground">
        Не удалось проверить занятость времени: {error}
      </p>
    )
  }
  if (loading && sorted.length === 0) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        Проверяем занятость времени…
      </p>
    )
  }
  if (sorted.length === 0) return null

  return (
    <div
      role="status"
      className="space-y-1.5 rounded-md border border-amber-500/60 bg-amber-500/10 p-3 text-sm"
    >
      <div className="flex items-center gap-1.5 font-medium">
        <AlertTriangle className="size-4 shrink-0 text-amber-600" />
        На это время уже что-то запланировано
      </div>
      <ul className="list-disc space-y-1 pl-5 text-xs">
        {sorted.map((conflict, index) => (
          <li key={`${conflict.source}-${conflict.owner}-${conflict.start}-${index}`}>
            {conflict.owner === "self" ? "У вас" : "У исполнителя"}{" "}
            {conflict.source === "google"
              ? "занято в Google Календаре"
              : "есть задача в CRM"}
            : {formatConflictRange(conflict.start, conflict.end)}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Это только предупреждение — задачу можно создать или сохранить.
      </p>
    </div>
  )
}

/**
 * Финальная проверка перед сохранением задачи. Если найдены пересечения,
 * спрашивает подтверждение; «Отмена» позволяет изменить время. При ошибке
 * проверки сохранение не блокируется.
 */
export async function confirmTaskConflicts(
  input: ConflictCheckProps,
  actionLabel = "создать задачу"
): Promise<boolean> {
  if (!input.start) return true
  try {
    const response = await checkTaskConflicts({
      start: input.start,
      durationMinutes: input.durationMinutes,
      assigneeId: input.assigneeId || undefined,
      projectId: input.projectId || undefined,
      excludeTaskId: input.excludeTaskId || undefined,
    })
    const conflicts = [...response.data.conflicts].sort(
      (a, b) => new Date(a.start).getTime() - new Date(b.start).getTime()
    )
    if (conflicts.length === 0) return true
    const lines = conflicts.map(
      (conflict) =>
        `— ${conflict.owner === "self" ? "У вас" : "У исполнителя"} ${
          conflict.source === "google" ? "занято в Google Календаре" : "есть задача в CRM"
        }: ${formatConflictRange(conflict.start, conflict.end)}`
    )
    return window.confirm(
      `На это время уже что-то запланировано:\n${lines.join("\n")}\n\nВсё равно ${actionLabel}?`
    )
  } catch {
    return true
  }
}
