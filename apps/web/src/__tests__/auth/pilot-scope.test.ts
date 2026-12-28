import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'

const { resolveSession } = vi.hoisted(() => ({ resolveSession: vi.fn() }))
vi.mock('@/lib/auth/session', () => ({ resolveSession }))
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))

import { proxy } from '@/proxy'
import type { SessionUser } from '@/lib/auth/session'
import { claimsModuleEnabled, learningModuleEnabled, PILOT_CLAIMS_FLAG, PILOT_LEARNING_FLAG } from '@/lib/auth/pilot-scope'
import { claims } from '@/lib/db/claims'
import { claimSettlements } from '@/lib/db/claim-settlements'
import { claimSettlementExecution } from '@/lib/db/claim-settlement-execution'
import { assignPublishedPrograms, learningOverview } from '@/lib/db/learning'

const actor: SessionUser = { id: 'u1', email: 'u1@example.invalid', name: 'Test', roleCodes: ['admin'], isActive: true }
const req = (path: string, init?: { method?: string; token?: string }) =>
  new NextRequest('http://localhost' + path, {
    method: init?.method ?? 'GET',
    headers: init?.token ? { cookie: 'pro_session=' + init.token } : {},
  })

beforeEach(() => {
  vi.resetAllMocks()
  resolveSession.mockResolvedValue(actor)
})
afterEach(() => {
  vi.unstubAllEnvs()
})

describe('pilot scope flags (REL-03-FIX-01)', () => {
  it('missing or malformed value disables the module; only 1/true enable it', () => {
    for (const bad of [undefined, '', '0', 'false', 'yes', 'on', 'enabled', '2', 'truee']) {
      vi.stubEnv(PILOT_CLAIMS_FLAG, bad as string)
      vi.stubEnv(PILOT_LEARNING_FLAG, bad as string)
      expect(claimsModuleEnabled()).toBe(false)
      expect(learningModuleEnabled()).toBe(false)
    }
    for (const good of ['1', 'true', 'TRUE', ' true ']) {
      vi.stubEnv(PILOT_CLAIMS_FLAG, good)
      vi.stubEnv(PILOT_LEARNING_FLAG, good)
      expect(claimsModuleEnabled()).toBe(true)
      expect(learningModuleEnabled()).toBe(true)
    }
  })

  describe('OFF mode (missing flag)', () => {
    beforeEach(() => {
      vi.stubEnv(PILOT_CLAIMS_FLAG, undefined as unknown as string)
      vi.stubEnv(PILOT_LEARNING_FLAG, undefined as unknown as string)
    })

    it.each(['/api/claims', '/api/claims/x', '/api/claims/x/settlements/y/execute', '/claims', '/api/learning', '/learning', '/learning/'])(
      'proxy returns 404 for disabled %s without touching the session',
      async (path) => {
        const res = await proxy(req(path, { token: 'valid' }))
        expect(res.status).toBe(404)
        expect(resolveSession).not.toHaveBeenCalled()
      },
    )

    it('direct server operations fail closed without writes', async () => {
      await expect(claims.list(actor)).rejects.toThrow('Рекламация не найдена.')
      await expect(claims.get('id', actor)).rejects.toThrow('Рекламация не найдена.')
      await expect(claims.create(actor, {})).rejects.toThrow('Рекламация не найдена.')
      await expect(claims.updateDraft('id', actor, {})).rejects.toThrow('Рекламация не найдена.')
      await expect(claims.act('id', 'submit', actor)).rejects.toThrow('Рекламация не найдена.')
      await expect(claimSettlements.list('id', actor)).rejects.toThrow('Рекламация не найдена.')
      await expect(claimSettlements.submit('id', 'key', {}, actor)).rejects.toThrow('Рекламация не найдена.')
      await expect(claimSettlements.review('id', 's', 'approve', {}, actor)).rejects.toThrow('Рекламация не найдена.')
      await expect(claimSettlementExecution.execute('id', 's', 'key', {}, actor)).rejects.toThrow('Рекламация не найдена.')
      await expect(learningOverview('u1', ['admin'], true)).rejects.toThrow('Обучение недоступно.')
      await expect(assignPublishedPrograms({} as never, 'u1', 'admin')).resolves.toBe(0)
    })
  })

  describe('ON mode (explicit flag)', () => {
    beforeEach(() => {
      vi.stubEnv(PILOT_CLAIMS_FLAG, '1')
      vi.stubEnv(PILOT_LEARNING_FLAG, 'true')
    })

    it.each(['/api/claims', '/api/learning'])('proxy lets an authenticated user through to %s', async (path) => {
      const res = await proxy(req(path, { token: 'valid' }))
      expect(res.status).toBe(200)
      expect(resolveSession).toHaveBeenCalledWith('valid')
    })

    it('requires a live session for enabled modules', async () => {
      resolveSession.mockResolvedValue(null)
      expect((await proxy(req('/api/claims', { token: 'revoked' }))).status).toBe(401)
      expect((await proxy(req('/api/learning', { token: 'revoked' }))).status).toBe(401)
    })
  })
})
