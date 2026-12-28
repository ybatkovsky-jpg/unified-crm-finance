import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const m = vi.hoisted(() => ({
  getSession: vi.fn(), requireSession: vi.fn(),
  findById: vi.fn(), approve: vi.fn(), transitionStatus: vi.fn(),
  projectsFindUnique: vi.fn(), softDelete: vi.fn(),
}))
vi.mock('@/lib/auth/session', () => ({
  getSession: m.getSession, requireSession: m.requireSession,
  resolveSession: vi.fn(), getSessionForUpdate: vi.fn(), getSessionToken: vi.fn(), sessionDigest: vi.fn(),
}))
vi.mock('@/lib/db/invoices', () => ({ invoices: { findById: m.findById, approve: m.approve, transitionStatus: m.transitionStatus } }))
vi.mock('@/lib/db/projects', () => ({ projects: { findUnique: m.projectsFindUnique, softDelete: m.softDelete } }))
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))

import { PATCH as statusPATCH } from '@/app/api/invoices/[id]/status/route'
import { DELETE as projectDELETE } from '@/app/api/projects/[id]/route'

const admin = { id: 'u1', email: 'u1@example.invalid', name: 'Admin', roleCodes: ['admin'], isActive: true }
const params = { params: Promise.resolve({ id: 'x1' }) }
const forbidden = () => Object.assign(new Error('Недостаточно полномочий.'), { statusCode: 403 })
const statusReq = (status: string) => new NextRequest('http://localhost/api/invoices/x1/status', {
  method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ status }),
})
const deleteReq = () => new NextRequest('http://localhost/api/projects/x1', { method: 'DELETE' })

beforeEach(() => {
  vi.clearAllMocks()
  m.getSession.mockResolvedValue(admin)
  m.requireSession.mockResolvedValue(admin)
  m.findById.mockResolvedValue({ id: 'x1', status: 'verified', Project: { managerId: 'other', deletedAt: null } })
  m.approve.mockResolvedValue({ id: 'x1', status: 'approved' })
  m.transitionStatus.mockResolvedValue({ id: 'x1', status: 'verified' })
  m.projectsFindUnique.mockResolvedValue({ id: 'x1' })
  m.softDelete.mockResolvedValue({ id: 'x1', deletedAt: new Date() })
})

describe('R3-CLOSE-02: error mapping for invoice status and project deletion', () => {
  it('invoice status: fresh permission rejection maps to 403 without partial transition', async () => {
    m.approve.mockRejectedValueOnce(forbidden())
    const res = await statusPATCH(statusReq('approved'), params)
    expect(res.status).toBe(403)
    expect(m.transitionStatus).not.toHaveBeenCalled()
    const body = await res.json()
    expect(body.error).toBe('Forbidden')
  })

  it('invoice status: missing session -> 401, inaccessible invoice -> 404, insufficient section -> 403', async () => {
    m.getSession.mockResolvedValueOnce(null)
    expect((await statusPATCH(statusReq('verified'), params)).status).toBe(401)

    m.getSession.mockResolvedValueOnce({ ...admin, roleCodes: ['installer'] })
    expect((await statusPATCH(statusReq('verified'), params)).status).toBe(403)

    m.findById.mockResolvedValueOnce(null)
    expect((await statusPATCH(statusReq('verified'), params)).status).toBe(404)
  })

  it('project delete: fresh admin rejection maps to 403 and no delete result', async () => {
    m.softDelete.mockRejectedValueOnce(forbidden())
    const res = await projectDELETE(deleteReq(), params)
    expect(res.status).toBe(403)
    const body = await res.json()
    expect(body.error).toBe('Forbidden')
  })

  it('project delete: missing session -> 401, inaccessible project -> 404, non-admin -> 403', async () => {
    m.requireSession.mockRejectedValueOnce(new Error('UNAUTHORIZED'))
    expect((await projectDELETE(deleteReq(), params)).status).toBe(401)

    m.projectsFindUnique.mockResolvedValueOnce(null)
    expect((await projectDELETE(deleteReq(), params)).status).toBe(404)

    m.requireSession.mockResolvedValueOnce({ ...admin, roleCodes: ['installer'] })
    expect((await projectDELETE(deleteReq(), params)).status).toBe(403)
  })
})
