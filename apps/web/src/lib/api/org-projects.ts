import { bindMethods, parseJson, parseApiError } from './shared'

export const statuses = { todo: 'К выполнению', in_progress: 'В работе', done: 'Готово' }
export type Status = keyof typeof statuses
type Person = { id: string; name: string }
export type DraftTask = { title: string; assigneeId: string; required: boolean; due: string }
export type Draft = {
  title: string
  outcome: string
  deadline: string
  leadId: string
  observers: string[]
  stages: { name: string; tasks: DraftTask[] }[]
}
export type ProjectTask = {
  id: string
  title: string
  assigneeId: string
  status: Status
  dueDate: string
  durationMinutes?: number | null
  orgRequired: boolean
  orgStageId: string
  orgSuccessors?: { successorId: string }[]
  orgPredecessors?: { predecessorId: string }[]
  orgSubtasks?: { childId: string }[]
  orgSubtaskParents?: { parentId: string }[]
}
export type Project = {
  id: string
  number: number
  title: string
  outcome: string
  deadline: string
  members: { role: string; user: Person }[]
  stages: { id: string; name: string; tasks: ProjectTask[] }[]
}
export type ProjectTemplate = { id: string; title: string; definition: Draft; updatedAt: string }
export type Workspace = { templates?: ProjectTemplate[]; actor: string; manage: boolean; people: Person[]; projects: Project[] }

export const projectFilters = { all: 'Все', executor: 'Мои', lead: 'Контролирую', observer: 'Наблюдаю' }
export function projectMatches(project: Project, actor: string, role: keyof typeof projectFilters) {
  if (role === 'all') return true
  if (role === 'executor') return project.stages.some(s => s.tasks.some(t => t.assigneeId === actor))
  return project.members.some(m => m.user.id === actor && m.role === role)
}

export function progress(tasks: Pick<ProjectTask, 'orgRequired' | 'status'>[]) {
  const required = tasks.filter((t) => t.orgRequired)
  const done = required.filter((t) => t.status === 'done').length
  return {
    done,
    total: required.length,
    percent: required.length ? Math.floor((done * 100) / required.length) : 0,
  }
}

class OrgProjectsClient {
  constructor(private fetchFn: typeof fetch = (...args) => fetch(...args)) {}
  private async request<T>(method: string, data?: unknown) {
    const response = await this.fetchFn('/api/org/projects', {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    })
    if (!response.ok) return parseApiError(response)
    return parseJson<T>(response)
  }
  list() {
    return this.request<Workspace>('GET')
  }
  template(action: 'saveTemplate' | 'archiveTemplate', draft?: Draft, target?: ProjectTemplate) {
    return this.request<ProjectTemplate[]>('POST', { action, draft, id: target?.id, updatedAt: target?.updatedAt })
  }
  create(draft: Draft) {
    return this.request<{ id: string }>('POST', draft)
  }
  dependency(projectId: string, predecessorId: string, successorId: string, action: 'add' | 'remove') {
    return this.request<{ predecessorId: string; successorId: string }>('PATCH', { relation: 'dependency', projectId, predecessorId, successorId, action })
  }
  subtask(projectId: string, parentId: string, childId: string, action: 'add' | 'remove') {
    return this.request<{ parentId: string; childId: string }>('PATCH', { projectId, parentId, childId, action })
  }
  move(projectId: string, task: ProjectTask, status: Status) {
    return this.request<{ id: string }>('PATCH', {
      projectId,
      taskId: task.id,
      previous: task.status,
      status,
    })
  }
}
export const orgProjectsApi = bindMethods(new OrgProjectsClient())
