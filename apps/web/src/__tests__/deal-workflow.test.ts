/**
 * Автоматические задачи сделки привязаны к стадиям воронки:
 * шаг определяется текущей стадией, а завершение шага переводит сделку
 * на следующую стадию.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => {
  const tx = {
    task: { findUnique: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
    deal: { findFirst: vi.fn(), update: vi.fn() },
    dealStage: { findMany: vi.fn() },
    dealHistory: { create: vi.fn() },
    auditLog: { create: vi.fn() },
    $queryRaw: vi.fn(),
  }
  return {
    tx,
    prisma: { $transaction: vi.fn(async (run: (transaction: typeof tx) => Promise<unknown>) => run(tx)) },
    notifyDealStageChange: vi.fn().mockResolvedValue(undefined),
  }
})

vi.mock('@/lib/db/prisma', () => ({ prisma: db.prisma }))
vi.mock('@/lib/notifications/events', () => ({
  notifyDealStageChange: db.notifyDealStageChange,
  notifyDealLost: vi.fn(),
}))

import {
  completeDealWorkflowStep,
  DealWorkflowStepError,
} from '@/lib/db/deal-workflow'
import {
  dealSalesStepForStage,
  dealTaskStep,
  isDealSalesStep,
  manualDealSteps,
  nextDealStage,
} from '@/lib/deal-workflow'

const stages = [
  { id: 's-new', name: 'Новый лид', order: 1, isLostStage: false, isWonStage: false },
  { id: 's-qualified', name: 'Квалификация', order: 2, isLostStage: false, isWonStage: false },
  { id: 's-contract', name: 'Договор', order: 6, isLostStage: false, isWonStage: false },
  { id: 's-won', name: 'Выиграно', order: 7, isLostStage: false, isWonStage: true },
  { id: 's-lost', name: 'Потеряно', order: 8, isLostStage: true, isWonStage: false },
]

describe('deal-workflow: привязка шагов к стадиям воронки', () => {
  it('у каждой коммерческой стадии своя задача', () => {
    expect(dealSalesStepForStage('new')?.code).toBe('call')
    expect(dealSalesStepForStage('qualified')?.code).toBe('meeting')
    expect(dealSalesStepForStage('meeting')?.code).toBe('present')
    expect(dealSalesStepForStage('proposal')?.code).toBe('approval')
    expect(dealSalesStepForStage('negotiation')?.code).toBe('contract')
    expect(dealSalesStepForStage('contract')).toBeUndefined()
  })

  it('шаги продаж можно отметить выполненными вручную', () => {
    for (const code of ['call', 'meeting', 'present', 'approval', 'contract']) {
      expect(isDealSalesStep(code)).toBe(true)
      expect(manualDealSteps.has(code)).toBe(true)
    }
    expect(isDealSalesStep('sign')).toBe(false)
    expect(dealTaskStep('deal-workflow:deal-1:call')).toBe('call')
  })

  it('следующая стадия берётся по порядку и пропускает проигрышные', () => {
    expect(nextDealStage(stages, 's-new')?.id).toBe('s-qualified')
    expect(nextDealStage(stages, 's-qualified')?.id).toBe('s-contract')
    expect(nextDealStage(stages, 's-won')).toBeUndefined() // после выигрыша проигрышную не предлагаем
    expect(nextDealStage(stages, 's-lost')).toBeUndefined()
    expect(nextDealStage(stages, 'unknown')).toBeUndefined()
  })
})

describe('completeDealWorkflowStep', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    db.tx.task.findUnique.mockResolvedValue({
      id: 'deal-workflow:deal-1:call',
      title: 'Позвонить клиенту',
      status: 'todo',
      dealId: 'deal-1',
      deletedAt: null,
    })
    db.tx.deal.findFirst.mockResolvedValue({
      id: 'deal-1',
      title: 'Кухня',
      managerId: 'manager-1',
      stageId: 's-new',
      pipelineId: 'pipeline-1',
      DealStage: { id: 's-new', code: 'new', name: 'Новый лид' },
    })
    db.tx.dealStage.findMany.mockResolvedValue(stages)
    db.tx.task.findFirst.mockResolvedValue(null)
    db.tx.task.update.mockResolvedValue({
      id: 'deal-workflow:deal-1:call',
      title: 'Позвонить клиенту',
      status: 'done',
      dealId: 'deal-1',
    })
    db.tx.auditLog.create.mockResolvedValue({})
    db.tx.deal.update.mockResolvedValue({})
    db.tx.dealHistory.create.mockResolvedValue({})
    db.prisma.$transaction.mockImplementation(async (run: (tx: typeof db.tx) => Promise<unknown>) => run(db.tx))
  })

  it('закрывает задачу и переводит сделку на следующую стадию воронки', async () => {
    await completeDealWorkflowStep('deal-workflow:deal-1:call', 'user-1')

    expect(db.tx.task.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'deal-workflow:deal-1:call' },
        data: expect.objectContaining({ status: 'done' }),
      })
    )
    expect(db.tx.dealHistory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          dealId: 'deal-1',
          fromStageId: 's-new',
          toStageId: 's-qualified',
          changedBy: 'user-1',
        }),
      })
    )
    expect(db.tx.deal.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'deal-1' },
        data: expect.objectContaining({ stageId: 's-qualified' }),
      })
    )
    expect(db.notifyDealStageChange).toHaveBeenCalledWith(
      'manager-1', 'Кухня', 'Новый лид', 'Квалификация', 'deal-1'
    )
  })

  it('не даёт завершить устаревшую задачу чужого этапа', async () => {
    db.tx.deal.findFirst.mockResolvedValueOnce({
      id: 'deal-1',
      title: 'Кухня',
      managerId: 'manager-1',
      stageId: 's-qualified',
      pipelineId: 'pipeline-1',
      DealStage: { id: 's-qualified', code: 'qualified', name: 'Квалификация' },
    })

    await expect(completeDealWorkflowStep('deal-workflow:deal-1:call', 'user-1'))
      .rejects.toBeInstanceOf(DealWorkflowStepError)
    expect(db.tx.task.update).not.toHaveBeenCalled()
    expect(db.tx.deal.update).not.toHaveBeenCalled()
  })

  it('не двигает сделку повторно, если задача уже выполнена', async () => {
    db.tx.task.findUnique.mockResolvedValue({
      id: 'deal-workflow:deal-1:call',
      title: 'Позвонить клиенту',
      status: 'done',
      dealId: 'deal-1',
      deletedAt: null,
    })

    await expect(completeDealWorkflowStep('deal-workflow:deal-1:call', 'user-1'))
      .rejects.toBeInstanceOf(DealWorkflowStepError)
    expect(db.tx.task.update).not.toHaveBeenCalled()
    expect(db.tx.deal.update).not.toHaveBeenCalled()
  })

  it('не меняет задачу и стадию, если проверка прав не прошла', async () => {
    const authorize = vi.fn().mockRejectedValue(new Error('Forbidden'))

    await expect(completeDealWorkflowStep('deal-workflow:deal-1:call', 'user-1', authorize))
      .rejects.toThrow('Forbidden')
    expect(authorize).toHaveBeenCalledWith(expect.objectContaining({ id: 'deal-workflow:deal-1:call' }), db.tx)
    expect(db.tx.task.update).not.toHaveBeenCalled()
    expect(db.tx.deal.update).not.toHaveBeenCalled()
  })
})
