import { NextRequest } from 'next/server'
import { beforeEach,expect, it, vi } from 'vitest'

const db = vi.hoisted(() => {
  const projectPayment = { createMany: vi.fn() }
  const tx = {
    $queryRaw: vi.fn().mockResolvedValue([{id:'deal-1'}]),
    contract: { create: vi.fn().mockResolvedValue({ id: 'contract-1' }),findUnique:vi.fn().mockResolvedValue(null) },
    project: { create: vi.fn().mockResolvedValue({ id: 'project-1' }),findUnique:vi.fn().mockResolvedValue(null) },
    contact:{findFirst:vi.fn().mockResolvedValue({id:'contact-1'})},
    dealStage:{findFirst:vi.fn().mockResolvedValue({id:'stage-1'}),findUnique:vi.fn().mockResolvedValue({id:'stage-1',pipelineId:'pipeline-1',isWonStage:false,isLostStage:false})},
    projectStage: { createMany: vi.fn() },
    projectPayment,
    designerBonus: { create: vi.fn() },
    dealHistory: { create: vi.fn(),findFirst:vi.fn().mockResolvedValue(null) },
    auditLog:{create:vi.fn()},
    deal: { update: vi.fn(),findFirst:vi.fn().mockResolvedValue({id:'deal-1',title:'Кухня',contactId:'contact-1',currency:'RUB',amount:0,pipelineId:'pipeline-1',stageId:'stage-1'}) },
  }
  return {
    projectPayment,
    project: tx.project,
    tx,
    prisma: {
      deal:tx.deal,
      dealStage:tx.dealStage,
      $transaction: vi.fn((run: (transaction: typeof tx) => Promise<unknown>) => run(tx)),
    },
  }
})

vi.mock('@/lib/db/prisma', () => ({ prisma: db.prisma }))
vi.mock('@/lib/db/deal-workflow', () => ({ syncDealWorkflowAfterChange: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({
  requireSession: vi.fn().mockResolvedValue({ id: 'director-1', roleCodes: ['director'] }),
  getSession:vi.fn().mockResolvedValue({id:'director-1',roleCodes:['director']}),
}))
vi.mock('@/lib/db/sequence', () => ({
  nextProjectNumber: vi.fn().mockResolvedValue('ПМ2026-0014'),
}))

import { POST } from '@/app/api/deals/[id]/convert-to-project/route'
import { requireSession, type SessionUser } from '@/lib/auth/session'
import { syncDealWorkflowAfterChange } from '@/lib/db/deal-workflow'

beforeEach(()=>{vi.clearAllMocks();db.tx.deal.findFirst.mockResolvedValue({id:'deal-1',title:'Кухня',contactId:'contact-1',currency:'RUB',amount:0,pipelineId:'pipeline-1',stageId:'stage-1'});db.tx.project.findUnique.mockResolvedValue(null);db.tx.contract.findUnique.mockResolvedValue(null)})

const manager: SessionUser = {
  id: 'manager-1', email: 'manager@local', name: 'Менеджер', roleCodes: ['manager_designer'], isActive: true,
}

it('создаёт этапы 70/30 при оформлении заказа и сохраняет всю сумму до копейки', async () => {
  const request = new NextRequest('http://localhost/api/deals/deal-1/convert-to-project', {
    method: 'POST',
    body: JSON.stringify({ contractAmount: 100.05 }),
  })

  const response = await POST(request, { params: Promise.resolve({ id: 'deal-1' }) })

  expect(response.status).toBe(201)
  expect(syncDealWorkflowAfterChange).toHaveBeenCalledWith({ dealId: 'deal-1' }, 'director-1')
  expect(db.prisma.$transaction).toHaveBeenCalledOnce()
  expect(db.projectPayment.createMany).toHaveBeenCalledExactlyOnceWith({
    data: [
      expect.objectContaining({ projectId: 'project-1', paymentType: 'prepayment', plannedAmount: 70.04 }),
      expect.objectContaining({ projectId: 'project-1', paymentType: 'final', plannedAmount: 30.01 }),
    ],
  })
})

it('передаёт в заказ ответственного за сделку из сессии менеджера', async () => {
  vi.mocked(requireSession).mockResolvedValueOnce(manager)
  db.prisma.deal.findFirst.mockResolvedValueOnce({
    id: 'deal-1', title: 'Кухня', contactId: 'contact-1', currency: 'RUB', pipelineId:'pipeline-1',stageId:'stage-1',managerId: 'manager-1',
  })
  const response = await POST(new NextRequest('http://localhost/api/deals/deal-1/convert-to-project', {
    method: 'POST', body: JSON.stringify({ managerId: 'manager-2' }),
  }), { params: Promise.resolve({ id: 'deal-1' }) })

  expect(response.status).toBe(201)
  expect(db.project.create).toHaveBeenLastCalledWith({ data: expect.objectContaining({ managerId: 'manager-1' }) })
})

it('отклоняет оформление заказа по сделке другого менеджера', async () => {
  vi.mocked(requireSession).mockResolvedValueOnce(manager)
  db.prisma.deal.findFirst.mockResolvedValueOnce({
    id: 'deal-1', title: 'Кухня', contactId: 'contact-1', currency: 'RUB', pipelineId:'pipeline-1',stageId:'stage-1',managerId: 'manager-2',
  })
  const response = await POST(new NextRequest('http://localhost/api/deals/deal-1/convert-to-project', {
    method: 'POST', body: '{}',
  }), { params: Promise.resolve({ id: 'deal-1' }) })

  expect(response.status).toBe(403)
})

it('locks Deal before checking reverse links and returns existing ids, without writes',async()=>{
 db.tx.project.findUnique.mockResolvedValueOnce({id:'historical-project',contractId:'historical-contract'})
 db.tx.contract.findUnique.mockResolvedValueOnce({id:'historical-contract'})
 const response=await POST(new NextRequest('http://localhost/api/deals/deal-1/convert-to-project',{method:'POST',body:'{}'}),{params:Promise.resolve({id:'deal-1'})})
 expect(response.status).toBe(409);expect(await response.json()).toMatchObject({projectId:'historical-project',contractId:'historical-contract'})
 expect(db.tx.$queryRaw.mock.invocationCallOrder[0]).toBeLessThan(db.tx.deal.findFirst.mock.invocationCallOrder[0])
 expect(db.tx.project.create).not.toHaveBeenCalled();expect(db.tx.contract.create).not.toHaveBeenCalled();expect(syncDealWorkflowAfterChange).not.toHaveBeenCalled()
})
it('maps last-defense Prisma unique violation to 409 and does not synchronize workflow',async()=>{
 db.tx.project.create.mockRejectedValueOnce({code:'P2002',meta:{target:['dealId']}})
 const response=await POST(new NextRequest('http://localhost/api/deals/deal-1/convert-to-project',{method:'POST',body:'{}'}),{params:Promise.resolve({id:'deal-1'})})
 expect(response.status).toBe(409);expect(db.tx.projectPayment.createMany).not.toHaveBeenCalled();expect(syncDealWorkflowAfterChange).not.toHaveBeenCalled()
})
it('rejects user supplied order number',async()=>{
 const response=await POST(new NextRequest('http://localhost/api/deals/deal-1/convert-to-project',{method:'POST',body:JSON.stringify({externalNumber:'ПМ2026-9999'})}),{params:Promise.resolve({id:'deal-1'})})
 expect(response.status).toBe(400);expect(db.tx.contract.create).not.toHaveBeenCalled()
})
