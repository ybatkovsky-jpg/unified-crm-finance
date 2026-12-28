import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const m = vi.hoisted(() => ({
  getSession: vi.fn(), requireSession: vi.fn(),
  materializeTaskReminders: vi.fn(), notifFindByUser: vi.fn(), notifCountUnread: vi.fn(),
  materializeInstances: vi.fn(), tasksFindOrg: vi.fn(), tasksFindWithFilters: vi.fn(), orgFindFunctionsForUser: vi.fn(),
  notifyTaskOverdue: vi.fn(), notifyProjectDeadline: vi.fn(),
  ensureDefaultStages: vi.fn(), projectsFindUnique: vi.fn(),
  ensurePaymentsDefault: vi.fn(), findByProject: vi.fn(), getCoverage: vi.fn(), requireProjectPaymentAccess: vi.fn(),
  prismaProjectFindFirst: vi.fn(), prismaProjectFindMany: vi.fn(), prismaDealFindUnique: vi.fn(),
}))
vi.mock('@/lib/auth/session', () => ({ getSession: m.getSession, requireSession: m.requireSession }))
vi.mock('@/lib/notifications/task-reminders', () => ({ materializeTaskReminders: m.materializeTaskReminders }))
vi.mock('@/lib/db/notifications', () => ({ notifications: { findByUser: m.notifFindByUser, countUnread: m.notifCountUnread } }))
vi.mock('@/lib/db/task-templates', () => ({ taskTemplates: { materializeInstances: m.materializeInstances } }))
vi.mock('@/lib/db/tasks', () => ({ tasks: { findOrgTasks: m.tasksFindOrg, findWithFilters: m.tasksFindWithFilters }, TASK_TYPES: [], TASK_STATUSES: [] }))
vi.mock('@/lib/db/org', () => ({ org: { findFunctionsForUser: m.orgFindFunctionsForUser } }))
vi.mock('@/lib/notifications/events', () => ({ notifyTaskOverdue: m.notifyTaskOverdue, notifyProjectDeadline: m.notifyProjectDeadline }))
vi.mock('@/lib/db/projects', () => ({ projects: { ensureDefaultStages: m.ensureDefaultStages, findUnique: m.projectsFindUnique } }))
vi.mock('@/lib/db/project-payments', () => ({
  projectPayments: { ensureDefaultStages: m.ensurePaymentsDefault, findByProject: m.findByProject, getCoverage: m.getCoverage },
  validateProjectPaymentPlan: vi.fn(),
}))
vi.mock('@/lib/auth/project-payment-access', () => ({ requireProjectPaymentAccess: m.requireProjectPaymentAccess }))
vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    project: { findFirst: m.prismaProjectFindFirst, findMany: m.prismaProjectFindMany },
    deal: { findUnique: m.prismaDealFindUnique },
  },
}))

import { GET as notificationsGET } from '@/app/api/notifications/route'
import { GET as orgTasksGET } from '@/app/api/org/tasks/route'
import { GET as tasksGET } from '@/app/api/tasks/route'
import { GET as projectGET } from '@/app/api/projects/[id]/route'
import { GET as paymentsGET } from '@/app/api/projects/[id]/payments/route'
import { GET as coverageGET } from '@/app/api/projects/[id]/payments/coverage/route'

const ORIGIN = 'https://crm.example'
const admin = { id: 'u1', email: 'u1@example.invalid', name: 'Admin', roleCodes: ['admin'], isActive: true }
const params = (id = 'p1') => ({ params: Promise.resolve({ id }) })

function req(path: string, kind: 'cross' | 'head' | 'same') {
  const init: { method?: string; headers: Record<string, string> } = kind === 'head'
    ? { method: 'HEAD', headers: { cookie: 'pro_session=valid' } }
    : kind === 'cross'
      ? { headers: { cookie: 'pro_session=valid', 'sec-fetch-site': 'cross-site' } }
      : { headers: { cookie: 'pro_session=valid', 'sec-fetch-site': 'same-origin', origin: ORIGIN } }
  return new NextRequest(ORIGIN + path, init)
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('APP_URL', ORIGIN)
  m.getSession.mockResolvedValue(admin)
  m.requireSession.mockResolvedValue(admin)
  m.materializeTaskReminders.mockResolvedValue(0)
  m.notifFindByUser.mockResolvedValue([])
  m.notifCountUnread.mockResolvedValue(0)
  m.materializeInstances.mockResolvedValue({ created: 0 })
  m.tasksFindOrg.mockResolvedValue([])
  m.tasksFindWithFilters.mockResolvedValue([])
  m.orgFindFunctionsForUser.mockResolvedValue([])
  m.notifyTaskOverdue.mockResolvedValue(null)
  m.notifyProjectDeadline.mockResolvedValue(null)
  m.ensureDefaultStages.mockResolvedValue([])
  m.projectsFindUnique.mockResolvedValue(null)
  m.ensurePaymentsDefault.mockResolvedValue([])
  m.findByProject.mockResolvedValue([])
  m.getCoverage.mockResolvedValue({})
  m.requireProjectPaymentAccess.mockResolvedValue(null)
  m.prismaProjectFindFirst.mockResolvedValue({ status: 'active' })
  m.prismaProjectFindMany.mockResolvedValue([])
})
afterEach(() => {
  vi.unstubAllEnvs()
})

const cases: Array<{ name: string; write: () => unknown; call: (kind: 'cross' | 'head' | 'same') => Promise<Response> }> = [
  { name: 'notifications', write: () => m.materializeTaskReminders, call: (k) => notificationsGET(req('/api/notifications', k)) },
  { name: 'org/tasks', write: () => m.materializeInstances, call: (k) => orgTasksGET(req('/api/org/tasks', k)) },
  { name: 'tasks', write: () => m.materializeInstances, call: (k) => tasksGET(req('/api/tasks', k)) },
  { name: 'projects/[id]', write: () => m.ensureDefaultStages, call: (k) => projectGET(req('/api/projects/p1', k), params()) },
  { name: 'projects/[id]/payments', write: () => m.ensurePaymentsDefault, call: (k) => paymentsGET(req('/api/projects/p1/payments', k), params()) },
  { name: 'projects/[id]/payments/coverage', write: () => m.ensurePaymentsDefault, call: (k) => coverageGET(req('/api/projects/p1/payments/coverage', k), params()) },
]

describe('REL-03-FINAL-HARDENING: six read routes never write on HEAD or cross-site GET', () => {
  for (const c of cases) {
    it(`${c.name}: cross-site GET is read-only; HEAD is read-only; same-origin GET keeps lazy maintenance`, async () => {
      const write = c.write() as ReturnType<typeof vi.fn>
      await c.call('cross')
      expect(write).not.toHaveBeenCalled()
      await c.call('head')
      expect(write).not.toHaveBeenCalled()
      const res = await c.call('same')
      expect(res.status).toBeLessThan(500)
      expect(write).toHaveBeenCalledTimes(1)
    })
  }
})
