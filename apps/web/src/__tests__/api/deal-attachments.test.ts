import { NextRequest, NextResponse } from 'next/server'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const dealAttachments = {
    list: vi.fn(),
    findById: vi.fn(),
    createWithFile: vi.fn(),
    update: vi.fn(),
    removeWithFile: vi.fn(),
  }
  return {
    dealAttachments,
    toDealAttachmentDto: vi.fn((row: unknown) => row),
    crmActor: vi.fn(),
    prisma: { deal: { findFirst: vi.fn() } },
    storage: {
      uploadFile: vi.fn(),
      deleteFile: vi.fn().mockResolvedValue(undefined),
      getPresignedUrl: vi.fn(),
      storageMode: vi.fn(() => 'local'),
    },
  }
})

vi.mock('@/lib/db/deal-attachments', () => ({
  dealAttachments: mocks.dealAttachments,
  toDealAttachmentDto: mocks.toDealAttachmentDto,
}))
vi.mock('@/lib/auth/crm-scope', () => ({
  crmActor: mocks.crmActor,
  dealScope: (actor: { id: string; roleCodes: string[] }) => ({
    deletedAt: null,
    ...(actor.roleCodes.includes('admin') || actor.roleCodes.includes('director')
      ? {}
      : { managerId: actor.id }),
  }),
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: mocks.prisma }))
vi.mock('@/lib/storage/s3', () => mocks.storage)

import { GET, POST } from '@/app/api/deals/[id]/attachments/route'

const manager = {
  id: 'manager-1',
  email: 'manager@local',
  name: 'Менеджер',
  roleCodes: ['manager_designer'],
  isActive: true,
}

const params = { params: Promise.resolve({ id: 'deal-1' }) }

beforeEach(() => {
  vi.clearAllMocks()
  mocks.crmActor.mockResolvedValue({ actor: manager, denied: null })
  mocks.prisma.deal.findFirst.mockResolvedValue({ id: 'deal-1' })
})

describe('GET /api/deals/[id]/attachments', () => {
  it('возвращает вложения сделки ответственному менеджеру', async () => {
    mocks.dealAttachments.list.mockResolvedValue([{ id: 'a1', name: 'КП', kind: 'offer' }])

    const response = await GET(
      new NextRequest('http://localhost/api/deals/deal-1/attachments'),
      params
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ data: [{ id: 'a1', name: 'КП', kind: 'offer' }] })
    expect(mocks.dealAttachments.list).toHaveBeenCalledWith('deal-1')
  })

  it('не отдаёт вложения чужой сделки', async () => {
    mocks.prisma.deal.findFirst.mockResolvedValue(null)

    const response = await GET(
      new NextRequest('http://localhost/api/deals/deal-1/attachments'),
      params
    )

    expect(response.status).toBe(404)
    expect(mocks.dealAttachments.list).not.toHaveBeenCalled()
  })

  it('требует авторизацию', async () => {
    mocks.crmActor.mockResolvedValue({
      actor: null,
      denied: NextResponse.json({ error: 'Unauthorized' }, { status: 401 }),
    })
    const response = await GET(
      new NextRequest('http://localhost/api/deals/deal-1/attachments'),
      params
    )
    expect(response.status).toBe(401)
  })
})

describe('POST /api/deals/[id]/attachments', () => {
  function uploadForm(fields: { kind?: string; name?: string } = {}) {
    const form = new FormData()
    form.append('file', new File(['hello'], 'KP-kuhnya.pdf', { type: 'application/pdf' }))
    if (fields.kind !== undefined) form.append('kind', fields.kind)
    if (fields.name !== undefined) form.append('name', fields.name)
    return new NextRequest('http://localhost/api/deals/deal-1/attachments', {
      method: 'POST',
      body: form,
    })
  }

  it('загружает файл с выбранным видом и ручным названием', async () => {
    mocks.dealAttachments.createWithFile.mockResolvedValue({
      id: 'a1', dealId: 'deal-1', kind: 'offer', name: 'КП для кухни',
    })

    const response = await POST(uploadForm({ kind: 'offer', name: '  КП   для кухни ' }), params)

    expect(response.status).toBe(201)
    expect(mocks.storage.uploadFile).toHaveBeenCalledTimes(1)
    const [storageKey, , mime] = mocks.storage.uploadFile.mock.calls[0]
    expect(storageKey).toMatch(/^deal\/deal-1\/.+\.pdf$/)
    expect(mime).toBe('application/pdf')
    expect(mocks.dealAttachments.createWithFile).toHaveBeenCalledWith(
      expect.objectContaining({
        dealId: 'deal-1',
        kind: 'offer',
        name: 'КП для кухни',
        uploadedBy: 'manager-1',
        file: expect.objectContaining({
          fileName: 'KP-kuhnya.pdf',
          mimeType: 'application/pdf',
          size: 5,
          bucket: 'local',
        }),
      })
    )
  })

  it('отклоняет неизвестный вид документа и не пишет файл в хранилище', async () => {
    const response = await POST(uploadForm({ kind: 'unknown' }), params)

    expect(response.status).toBe(400)
    expect(mocks.storage.uploadFile).not.toHaveBeenCalled()
    expect(mocks.dealAttachments.createWithFile).not.toHaveBeenCalled()
  })

  it('не позволяет прикрепить файл к чужой сделке', async () => {
    mocks.prisma.deal.findFirst.mockResolvedValue(null)

    const response = await POST(uploadForm({ kind: 'offer' }), params)

    expect(response.status).toBe(404)
    expect(mocks.storage.uploadFile).not.toHaveBeenCalled()
  })
})
