import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { prismaMock, getSessionMock, hashPasswordMock } = vi.hoisted(() => ({
  prismaMock: { user: { findUnique: vi.fn() }, role: { findMany: vi.fn() }, $transaction: vi.fn() },
  getSessionMock: vi.fn(),
  hashPasswordMock: vi.fn(),
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: prismaMock }))
vi.mock('@/lib/auth/session', () => ({ getSession: getSessionMock }))
vi.mock('@/lib/auth/password', () => ({ hashPassword: hashPasswordMock }))
vi.mock('@/lib/db/learning', () => ({ assignPublishedPrograms: vi.fn() }))
vi.mock('@/lib/auth/user-mutation', () => ({
  lockUserAdministration: vi.fn(),
  hasLiveLeadership: vi.fn().mockResolvedValue(true),
  canRemoveLeadership: vi.fn(),
}))

import { POST as createUser } from '@/app/api/users/route'
import { PATCH as patchUser } from '@/app/api/users/[id]/route'
import { PASSWORD_MAX_BYTES, PASSWORD_MIN_CHARS, passwordByteLength, passwordCharLength, passwordPolicyError } from '@/lib/auth/password-policy'

const admin = { id: 'admin1', email: 'admin@example.invalid', name: 'Admin', roleCodes: ['admin'], isActive: true }

beforeEach(() => {
  vi.resetAllMocks()
  getSessionMock.mockResolvedValue(admin)
  hashPasswordMock.mockResolvedValue('hashed')
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('server password policy (REL-03-FIX-02)', () => {
  it('requires at least 15 characters (Unicode code points)', () => {
    expect(PASSWORD_MIN_CHARS).toBe(15)
    expect(passwordPolicyError('a'.repeat(14))).toContain('15')
    expect(passwordPolicyError('a'.repeat(15))).toBeNull()
    expect(passwordPolicyError('я'.repeat(15))).toBeNull()
    expect(passwordCharLength('😀'.repeat(15))).toBe(15)
    expect(passwordPolicyError('😀'.repeat(14))).toContain('15')
    expect(passwordPolicyError('😀'.repeat(15))).toBeNull()
  })

  it('rejects more than 72 UTF-8 bytes instead of silently truncating', () => {
    expect(PASSWORD_MAX_BYTES).toBe(72)
    expect(passwordByteLength('a'.repeat(72))).toBe(72)
    expect(passwordPolicyError('a'.repeat(72))).toBeNull()
    expect(passwordPolicyError('a'.repeat(73))).toContain('72')
    expect(passwordPolicyError('я'.repeat(37))).toContain('72') // 74 bytes, 37 chars
    expect(passwordPolicyError('😀'.repeat(18))).toBeNull() // 72 bytes
    expect(passwordPolicyError('😀'.repeat(19))).toContain('72') // 76 bytes
  })

  it('rejects empty and non-string values', () => {
    expect(passwordPolicyError('')).not.toBeNull()
    expect(passwordPolicyError(null)).not.toBeNull()
    expect(passwordPolicyError(undefined)).not.toBeNull()
  })

  describe('API integration', () => {
    const create = (password: string) => createUser(new Request('http://localhost/api/users', {
      method: 'POST',
      body: JSON.stringify({ email: 'new@example.invalid', name: 'New User', password, roleCodes: ['manager_designer'] }),
    }))
    const patch = (password: string) => patchUser(new Request('http://localhost/api/users/target', {
      method: 'PATCH',
      body: JSON.stringify({ password }),
    }), { params: Promise.resolve({ id: 'target' }) })

    it('rejects short and oversized passwords on user creation without touching storage', async () => {
      for (const bad of ['short', 'a'.repeat(14), 'a'.repeat(73)]) {
        const res = await create(bad)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toMatch(/Пароль/)
      }
      expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
      expect(hashPasswordMock).not.toHaveBeenCalled()
      expect(prismaMock.$transaction).not.toHaveBeenCalled()
    })

    it('rejects short and oversized passwords on admin password change without touching storage', async () => {
      for (const bad of ['short', 'a'.repeat(14), 'a'.repeat(73)]) {
        const res = await patch(bad)
        expect(res.status).toBe(400)
        const body = await res.json()
        expect(body.error).toMatch(/Пароль/)
      }
      expect(prismaMock.user.findUnique).not.toHaveBeenCalled()
      expect(hashPasswordMock).not.toHaveBeenCalled()
      expect(prismaMock.$transaction).not.toHaveBeenCalled()
    })
  })
})
