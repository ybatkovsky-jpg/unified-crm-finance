/**
 * Unit-тесты notification events (PLAT-02).
 * Мокаем prisma + notifications repository.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest'

// ── Mocks (vi.fn inside factory — no external vars, избегаем hoisting) ──
vi.mock('@/lib/db/prisma', () => ({
  prisma: {
    notification: {
      findFirst: vi.fn(),
    },
  },
}))

vi.mock('@/lib/db/notifications', () => ({
  notifications: {
    create: vi.fn(),
  },
}))

import { Prisma } from '@prisma/client'
import { notify, notifyTaskOverdue, notifyNewLead, notifyDealStageChange, notifyProjectDeadline } from '../../lib/notifications/events'
import { prisma } from '@/lib/db/prisma'
import { notifications } from '@/lib/db/notifications'

describe('notify (базовая функция)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('создаёт уведомление без dedupeKey', async () => {
    vi.mocked(notifications.create).mockResolvedValueOnce({ id: 'n1' } as any)

    await notify({
      userId: 'user-1',
      type: 'test',
      title: 'Test',
      message: 'Hello',
    })

    expect(notifications.create).toHaveBeenCalledTimes(1)
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        type: 'test',
        title: 'Test',
        message: 'Hello',
        level: 'info',
        dedupeKey: null,
      })
    )
  })

  it('с dedupeKey — проверяет существующее и создаёт если нет дубля', async () => {
    vi.mocked(prisma.notification.findFirst).mockResolvedValueOnce(null)
    vi.mocked(notifications.create).mockResolvedValueOnce({ id: 'n2' } as any)

    await notify({
      userId: 'user-1',
      type: 'test',
      title: 'Test',
      message: 'Hello',
      dedupeKey: 'key-1',
    })

    expect(prisma.notification.findFirst).toHaveBeenCalledWith({
      where: {
        userId: 'user-1',
        isRead: false,
        dedupeKey: 'key-1',
      },
    })
    expect(notifications.create).toHaveBeenCalledTimes(1)
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        dedupeKey: 'key-1',
        metadata: { dedupeKey: 'key-1' },
      })
    )
  })

  it('с dedupeKey — НЕ создаёт если уже есть непрочитанное (dedupe fix)', async () => {
    vi.mocked(prisma.notification.findFirst).mockResolvedValueOnce({
      id: 'existing',
      dedupeKey: 'key-1',
      isRead: false,
    } as any)

    await notify({
      userId: 'user-1',
      type: 'test',
      title: 'Test',
      message: 'Hello',
      dedupeKey: 'key-1',
    })

    expect(notifications.create).not.toHaveBeenCalled()
  })

  it('не бросает исключение при ошибке создания (побочный эффект)', async () => {
    vi.mocked(notifications.create).mockRejectedValueOnce(new Error('DB down'))

    await expect(
      notify({ userId: 'u1', type: 't', title: 'T', message: 'M' })
    ).resolves.toBeUndefined()
  })
})

describe('notifyTaskOverdue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('создаёт с dedupeKey = task_overdue:${taskId}', async () => {
    vi.mocked(prisma.notification.findFirst).mockResolvedValueOnce(null)
    vi.mocked(notifications.create).mockResolvedValueOnce({ id: 'n3' } as any)

    await notifyTaskOverdue('assignee-1', 'Срочная задача', 'task-42', new Date('2026-06-01'))

    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'assignee-1',
        type: 'task_overdue',
        level: 'error',
        dedupeKey: 'task_overdue:task-42',
        link: '/tasks',
      })
    )
  })
})

describe('notifyNewLead', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('уведомляет менеджера о новом лиде', async () => {
    vi.mocked(notifications.create).mockResolvedValueOnce({ id: 'n4' } as any)

    await notifyNewLead('mgr-1', 'Иван Петров', 'lead-1')

    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'mgr-1',
        type: 'lead',
        title: 'Новый лид',
        link: '/crm/contacts',
      })
    )
  })
})

describe('notifyDealStageChange', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('уведомляет о смене стадии сделки', async () => {
    vi.mocked(notifications.create).mockResolvedValueOnce({ id: 'n5' } as any)

    await notifyDealStageChange('mgr-2', 'Кухня 12м', 'КП', 'Договор', 'deal-1')

    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'mgr-2',
        type: 'deal_stage',
        message: '«Кухня 12м»: КП → Договор',
        link: '/deals/deal-1',
      })
    )
  })
})

describe('E06-02 notification identity',()=>{
 beforeEach(()=>vi.clearAllMocks())
 const input={userId:'u',type:'test',title:'T',message:'M',dedupeKey:'key'}
 it('handles only the expected unread uniqueness conflict without logging failure',async()=>{
  const log=vi.spyOn(console,'error').mockImplementation(()=>{})
  try{
   vi.mocked(prisma.notification.findFirst).mockResolvedValue(null)
   vi.mocked(notifications.create).mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('duplicate',{code:'P2002',clientVersion:'test',meta:{target:['userId','dedupeKey']}}))
   await expect(notify(input)).resolves.toBeUndefined()
   expect(log).not.toHaveBeenCalled()
   vi.mocked(notifications.create).mockRejectedValueOnce(new Prisma.PrismaClientKnownRequestError('other duplicate',{code:'P2002',clientVersion:'test',meta:{target:['id']}}))
   await expect(notify(input)).resolves.toBeUndefined()
   expect(log).toHaveBeenCalledOnce()
  }finally{log.mockRestore()}
 })
 it('logs genuine failure with event identity without throwing',async()=>{
  const log=vi.spyOn(console,'error').mockImplementation(()=>{})
  try{
   const error=new Error('DB down')
   vi.mocked(prisma.notification.findFirst).mockResolvedValue(null)
   vi.mocked(notifications.create).mockRejectedValueOnce(error)
   await expect(notify(input)).resolves.toBeUndefined()
   expect(log).toHaveBeenCalledWith('[notify] failed to create notification:',{type:'test',userId:'u',dedupeKey:'key'},error)
  }finally{log.mockRestore()}
 })
 it('uses stable key for every day and checks legacy unread keys',async()=>{
  vi.mocked(prisma.notification.findFirst).mockResolvedValue(null)
  vi.mocked(notifications.create).mockResolvedValue({id:'n'} as any)
  for(const days of [60,59,30,1])await notifyProjectDeadline('u','Project','p',days)
  expect(notifications.create).toHaveBeenCalledTimes(4)
  for(const [data] of vi.mocked(notifications.create).mock.calls)expect(data.dedupeKey).toBe('project_deadline_60d:p')
  expect(prisma.notification.findFirst).toHaveBeenCalledWith({where:{userId:'u',isRead:false,OR:[{dedupeKey:'project_deadline_60d:p'},{type:'project_deadline',link:'/projects/p',dedupeKey:{startsWith:'project_deadline_',endsWith:':p'}}]}})
 })
})
