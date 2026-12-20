import type {Participation} from '@/components/tasks/task-control'
/**
 * Tasks API Client — PLAT-01.
 *
 * Создание/список задач + перенос/пересоздание/обновление.
 * Используется UI задач (выезды замер/монтаж + общие) и карточкой проекта.
 */
import type { Task } from '@prisma/client'
import { ApiClientError, parseApiError, parseJson } from './shared'

export { ApiClientError } from './shared'

const BASE_URL = '/api'

export interface TaskCreateInput {
  checklist?: string[]
  requiresAcceptance?: boolean
  requiresReview?: boolean
  reviewerId?: string
  title: string
  description?: string
  type?: string
  priority?: string
  dueDate?: string
  durationMinutes?: number | null
  reminderOffsets?: number[]
  contactId?: string
  projectId?: string
  dealId?: string
  assigneeId?: string
  createdBy?: string
}

export interface TaskUpdateInput {
  title?: string
  description?: string
  type?: string
  priority?: string
  status?: string
  assigneeId?: string
  dueDate?: string | null
  durationMinutes?: number | null
  reminderOffsets?: number[]
}

export interface TaskConflict {
  source: "google" | "crm"
  owner: "self" | "assignee"
  start: string
  end: string
}

export interface TaskConflictCheckInput {
  start: string
  durationMinutes: number
  assigneeId?: string
  projectId?: string
  excludeTaskId?: string
}

export interface TaskListParams {
  participating?: boolean
  projectId?: string
  dealId?: string
  assigneeId?: string
  status?: string
  type?: string
  dueBefore?: string
  overdue?: boolean
}

export type TaskData = Task & Participation & {
  User_Task_assigneeIdToUser?: { id: string; name: string | null; email: string } | null
}

export async function syncDealTasks(dealId: string): Promise<{ data: TaskData[] }> {
  const response = await fetch(`${BASE_URL}/deals/${dealId}/workflow`, { method: 'POST' })
  if (!response.ok) return parseApiError(response)
  return parseJson(response)
}

export async function createTask(data: TaskCreateInput): Promise<{ data: TaskData }> {
  const response = await fetch(`${BASE_URL}/tasks`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!response.ok) return parseApiError(response)
  return parseJson(response)
}

export async function getTasks(params: TaskListParams = {}): Promise<{ data: TaskData[]; count: number }> {
  const sp = new URLSearchParams()
  if (params.participating) sp.set('participating','1')
  if (params.projectId) sp.set('projectId', params.projectId)
  if (params.dealId) sp.set('dealId', params.dealId)
  if (params.assigneeId) sp.set('assigneeId', params.assigneeId)
  if (params.status) sp.set('status', params.status)
  if (params.type) sp.set('type', params.type)
  if (params.dueBefore) sp.set('dueBefore', params.dueBefore)
  if (params.overdue) sp.set('overdue', '1')
  const qs = sp.toString()
  const response = await fetch(`${BASE_URL}/tasks${qs ? `?${qs}` : ''}`)
  if (!response.ok) return parseApiError(response)
  return parseJson(response)
}

export async function updateTask(id: string, data: TaskUpdateInput): Promise<{ data: TaskData }> {
  const response = await fetch(`${BASE_URL}/tasks/${id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  })
  if (!response.ok) return parseApiError(response)
  return parseJson(response)
}

export async function rescheduleTask(
  id: string,
  body: { dueDate: string; failedReason?: string; cancel?: boolean; assigneeId?: string }
): Promise<{ data: TaskData }> {
  const response = await fetch(`${BASE_URL}/tasks/${id}/reschedule`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) return parseApiError(response)
  return parseJson(response)
}

export async function recreateTask(
  id: string,
  body: { dueDate: string; failedReason: string; assigneeId?: string }
): Promise<{ data: TaskData }> {
  const response = await fetch(`${BASE_URL}/tasks/${id}/recreate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!response.ok) return parseApiError(response)
  return parseJson(response)
}

/** Предупреждение о занятости времени: никогда не блокирует создание задачи. */
export async function checkTaskConflicts(
  input: TaskConflictCheckInput
): Promise<{ data: { conflicts: TaskConflict[] } }> {
  const response = await fetch(`${BASE_URL}/tasks/conflicts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  })
  if (!response.ok) return parseApiError(response)
  return parseJson(response)
}
