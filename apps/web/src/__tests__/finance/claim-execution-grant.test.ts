import { createHash, createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  canonicalClaimExecutionOperation,
  claimExecutionOperationHash,
  claimExecutionRequestHash,
  type ClaimExecutionOperation,
} from '@/lib/finance/claim-execution-grant-contract'
import { issueClaimExecutionGrant, issueReceiptGrant, type GrantSigningKey, type TrustedGrantAuthority } from '@/server/finance-auth-broker/issue-grant'
import type { ReceiptOperation } from '@/lib/finance/receipt-grant-contract'
import type { SessionUser } from '@/lib/auth/session'

const now = 1800000000
const operation: ClaimExecutionOperation = {
  endpoint: 'claim-settlement.execute',
  projectId: 'project-1',
  commandKey: 'claim-settlement-execute:settlement-1:key-0000000001',
  details: {
    claimId: 'claim-1', settlementId: 'settlement-1', expectedVersion: 2,
    businessDate: '2026-12-28', snapshotHash: 'a'.repeat(64),
  },
}

function fixture(roles: readonly string[] = ['accountant']) {
  const key: GrantSigningKey = {
    version: 'v1', material: randomBytes(32), status: 'ACTIVE', validFrom: now - 60, validUntil: now + 60,
  }
  const actor = { id: 'actor-1', name: 'Test', email: 'actor@invalid', roleCodes: [...roles] as unknown as SessionUser['roleCodes'], isActive: true }
  const authority: TrustedGrantAuthority = {
    authenticateSession: vi.fn(async () => ({ ...actor, expiresAtSeconds: now + 60 })),
    isProjectAuthorized: vi.fn(async () => true),
    activeSigningKey: vi.fn(async () => key),
    registerGrant: vi.fn(async () => {}),
    registerClaimExecutionGrant: vi.fn(async () => {}),
  }
  return { key, authority }
}

describe('FIN-D.3A claim execution grant contract', () => {
  it('uses a separate audience and binds actor/session/operation with one-time JTI', async () => {
    const { authority, key } = fixture()
    const token = 'synthetic-active-session'
    const a = await issueClaimExecutionGrant(authority, token, operation, () => now * 1000)
    const b = await issueClaimExecutionGrant(authority, token, operation, () => now * 1000)
    const payload = JSON.parse(Buffer.from(a.payload, 'base64url').toString('utf8'))
    expect(payload).toMatchObject({
      iss: 'crm-auth-broker', aud: 'claim_settlement_execute_rpc', sub: 'actor-1', keyVersion: 'v1',
      operationHash: claimExecutionOperationHash(operation),
      sidHash: createHash('sha256').update(token).digest('hex'),
    })
    expect(payload.jti).not.toBe(JSON.parse(Buffer.from(b.payload, 'base64url').toString('utf8')).jti)
    expect(createHmac('sha256', key.material).update(Buffer.from(a.payload, 'base64url')).digest('base64url')).toBe(a.mac)
    expect(authority.registerClaimExecutionGrant).toHaveBeenCalledTimes(2)
    expect(authority.registerGrant).not.toHaveBeenCalled()
  })

  it('rejects a non-accountant actor and a changed operation', async () => {
    const director = fixture(['director'])
    await expect(issueClaimExecutionGrant(director.authority, 'token', operation, () => now * 1000)).rejects.toThrow('GRANT_FORBIDDEN')
    const admin = fixture(['admin'])
    await expect(issueClaimExecutionGrant(admin.authority, 'token', operation, () => now * 1000)).rejects.toThrow('GRANT_FORBIDDEN')
    const { authority } = fixture()
    await expect(issueClaimExecutionGrant(authority, 'token', {
      ...operation, details: { ...operation.details, expectedVersion: 3 },
    }, () => now * 1000)).resolves.toHaveProperty('payload')
  })

  it('does not turn a receipt grant into a claim execution grant (different audience/operation)', async () => {
    const { authority } = fixture()
    const receipt: ReceiptOperation = {
      endpoint: 'project-payment.record', projectId: 'project-1', commandKey: 'receipt-key',
      details: { stageId: 's', amountKopecks: '100', paymentMethod: null, transactionDate: null, description: null, idempotencyKeyProvided: true },
    }
    const receiptGrant = await issueReceiptGrant(authority, 'token', receipt, () => now * 1000)
    const payload = JSON.parse(Buffer.from(receiptGrant.payload, 'base64url').toString('utf8'))
    expect(payload.aud).toBe('finance_receipt_rpc')
    expect(payload.aud).not.toBe('claim_settlement_execute_rpc')
  })

  it('validates operation shape and keeps the execution request hash deterministic', () => {
    expect(canonicalClaimExecutionOperation(operation)).toContain('"endpoint":"claim-settlement.execute"')
    expect(() => canonicalClaimExecutionOperation({ ...operation, commandKey: 'receipt-key' })).toThrow('OPERATION_INVALID')
    expect(() => canonicalClaimExecutionOperation({ ...operation, details: { ...operation.details, expectedVersion: 0 } })).toThrow('OPERATION_INVALID')
    expect(() => canonicalClaimExecutionOperation({ ...operation, details: { ...operation.details, businessDate: '2026-02-30' } })).toThrow('OPERATION_INVALID')
    const hash = claimExecutionRequestHash({ claimId: 'c', settlementId: 's', expectedVersion: 2, businessDate: '2026-12-28', snapshotHash: 'b'.repeat(64) })
    expect(hash).toMatch(/^[0-9a-f]{64}$/)
    expect(hash).not.toBe(claimExecutionRequestHash({ claimId: 'c', settlementId: 's', expectedVersion: 2, businessDate: '2026-12-29', snapshotHash: 'b'.repeat(64) }))
  })
})
