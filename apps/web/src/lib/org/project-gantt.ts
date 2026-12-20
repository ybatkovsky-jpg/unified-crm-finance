import type { ProjectTask } from '../api/org-projects'

export function ganttWindow(task: Pick<ProjectTask, 'dueDate' | 'durationMinutes'>) {
  const start = Date.parse(task.dueDate)
  if (!Number.isFinite(start)) return null
  const duration = task.durationMinutes
  return { start, end: start + (typeof duration === 'number' && Number.isFinite(duration) && duration > 0 ? duration * 60000 : 0) }
}

export function ganttBounds(tasks: Pick<ProjectTask, 'dueDate' | 'durationMinutes'>[], deadline: string) {
  const windows = tasks.map(ganttWindow).filter((w): w is NonNullable<typeof w> => w !== null)
  const dates = windows.flatMap(w => [w.start, w.end])
  const limit = Date.parse(deadline)
  if (Number.isFinite(limit)) dates.push(limit)
  if (!dates.length) return null
  const start = Math.min(...dates)
  return { start, end: Math.max(start + 86400000, ...dates) }
}
