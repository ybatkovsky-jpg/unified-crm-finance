import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const mocks = vi.hoisted(() => ({
  logisticsActor: vi.fn(),
  listObligations: vi.fn(async () => [{ id: 'o1' }]),
  createObligation: vi.fn(async () => ({ id: 'o2' })),
  logisticsError: vi.fn((e: unknown) => new Response(JSON.stringify({ error: String(e) }), { status: 500 })),
  listCostEvents: vi.fn(async () => []),
  listCostRecognitions: vi.fn(async () => []),
}))
const { logisticsActor, listObligations, createObligation, logisticsError, listCostEvents, listCostRecognitions } = mocks

vi.mock('@/lib/db/logistics-access', () => ({ logisticsActor: mocks.logisticsActor, logisticsError: mocks.logisticsError }))
vi.mock('@/lib/db/finance-recognition', () => ({ financeRecognition: { listObligations: mocks.listObligations, createObligation: mocks.createObligation } }))
vi.mock('@/lib/db/finance-cost', () => ({ financeCost: { listCostEvents: mocks.listCostEvents, listCostRecognitions: mocks.listCostRecognitions } }))

import { GET as getObligations, POST as createObligationRoute } from '@/app/api/projects/[id]/finance/obligations/route'
import { GET as getCostEvents } from '@/app/api/projects/[id]/finance/cost-events/route'

const reader = { id: 'u1', email: 'u1@example.invalid', name: 'Reader', roleCodes: ['manager_designer'], isActive: true }
const writer = { id: 'u2', email: 'u2@example.invalid', name: 'Writer', roleCodes: ['accountant'], isActive: true }

describe('finance recognition GET/POST permissions', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('allows finance-section non-writer to GET obligation list', async () => {
    logisticsActor.mockResolvedValue(reader)
    const res = await getObligations(new NextRequest('http://localhost/api/projects/p1/finance/obligations'), { params: Promise.resolve({ id: 'p1' }) })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ data: [{ id: 'o1' }] })
    expect(logisticsActor).toHaveBeenCalledWith('finance')
  })

  it('allows finance-section non-writer to GET cost events list', async () => {
    logisticsActor.mockResolvedValue(reader)
    const res = await getCostEvents(new NextRequest('http://localhost/api/projects/p1/finance/cost-events'), { params: Promise.resolve({ id: 'p1' }) })
    expect(res.status).toBe(200)
  })

  it('rejects POST obligation for non-finance-officer before mutation', async () => {
    logisticsActor.mockResolvedValue(reader)
    const req = new NextRequest('http://localhost/api/projects/p1/finance/obligations', { method: 'POST', body: JSON.stringify({ code: 'OB', amountKopecks: '1' }), headers: { 'content-type': 'application/json' } })
    const res = await createObligationRoute(req, { params: Promise.resolve({ id: 'p1' }) })
    expect(res.status).toBe(403)
    expect(createObligation).not.toHaveBeenCalled()
  })

  it('allows POST obligation for accountant and returns201', async () => {
    logisticsActor.mockResolvedValue(writer)
    const req = new NextRequest('http://localhost/api/projects/p1/finance/obligations', { method: 'POST', body: JSON.stringify({ code: 'OB', amountKopecks: '1' }), headers: { 'content-type': 'application/json' } })
    const res = await createObligationRoute(req, { params: Promise.resolve({ id: 'p1' }) })
    expect(res.status).toBe(201)
    expect(createObligation).toHaveBeenCalledWith('p1', { code: 'OB', amountKopecks: '1' }, writer)
  })
})
