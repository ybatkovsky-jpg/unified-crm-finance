import { createHash, createHmac, randomBytes } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { receiptOperationHash, canonicalJson, type ReceiptOperation } from '@/lib/finance/receipt-grant-contract'
import { issueReceiptGrant, type GrantSigningKey, type TrustedGrantAuthority } from '@/server/finance-auth-broker/issue-grant'

const now = 1800000000
const receipt: ReceiptOperation = {
  endpoint: 'project-payment.record', projectId: 'project-1', commandKey: 'receipt-key',
  details: { stageId: 'stage-1', amountKopecks: '12345', paymentMethod: 'bank', transactionDate: null, description: 'Оплата', idempotencyKeyProvided: true },
}

function fixture() {
  const key: GrantSigningKey = {
    version: 'v1', material: randomBytes(32), status: 'ACTIVE', validFrom: now - 60, validUntil: now + 60,
  }
  const actor = { id: 'accountant', name: 'Test', email: 'accountant@invalid', roleCodes: ['accountant'] as const, isActive: true }
  const authority: TrustedGrantAuthority = {
    authenticateSession: vi.fn(async () => ({ ...actor, roleCodes: [...actor.roleCodes], expiresAtSeconds: now + 60 })),
    isProjectAuthorized: vi.fn(async () => true),
    activeSigningKey: vi.fn(async () => key),
    registerGrant: vi.fn(async () => {}),
    registerClaimExecutionGrant: vi.fn(async () => {}),
  }
  return { key, authority }
}

describe('isolated receipt grant contract', () => {
  it('binds exact bytes, authenticated user, session and operation with a fresh JTI', async () => {
    const { authority, key } = fixture()
    const token = 'synthetic-active-session'
    const a = await issueReceiptGrant(authority, token, receipt, () => now * 1000)
    const b = await issueReceiptGrant(authority, token, receipt, () => now * 1000)
    const bytes = Buffer.from(a.payload, 'base64url')
    const payload = JSON.parse(bytes.toString('utf8'))
    expect(payload).toMatchObject({
      iss: 'crm-auth-broker', aud: 'finance_receipt_rpc', sub: 'accountant', keyVersion: 'v1',
      sidHash: createHash('sha256').update(token).digest('hex'),
      operationHash: receiptOperationHash(receipt), iat: now, nbf: now, exp: now + 30,
    })
    expect(a.mac).toBe(createHmac('sha256', key.material).update(bytes).digest('base64url'))
    expect(JSON.parse(Buffer.from(b.payload, 'base64url').toString('utf8')).jti).not.toBe(payload.jti)
    expect(bytes.toString()).not.toContain(token)
    expect(authority.registerGrant).toHaveBeenNthCalledWith(1, a)
    expect(authority.registerGrant).toHaveBeenNthCalledWith(2, b)
    expect(authority.isProjectAuthorized).toHaveBeenCalledWith(expect.objectContaining({ id: 'accountant' }), 'project-1')
    const forged = Buffer.from(JSON.stringify({ ...payload, sub: 'director' }))
    expect(createHmac('sha256', key.material).update(forged).digest('base64url')).not.toBe(a.mac)
  })

  it('rejects actor injection, ambiguous numbers, unexpected fields and changed scope', async () => {
    const { authority } = fixture()
    const reordered = { ...receipt, details: Object.fromEntries(Object.entries(receipt.details).reverse()) }
    expect(receiptOperationHash(reordered)).toBe(receiptOperationHash(receipt))
    expect(receiptOperationHash({ ...receipt, projectId: 'foreign' })).not.toBe(receiptOperationHash(receipt))
    expect(receiptOperationHash({ ...receipt, details: { ...receipt.details, amountKopecks: '12346' } })).not.toBe(receiptOperationHash(receipt))
    await expect(issueReceiptGrant(authority, 'token', { ...receipt, details: { ...receipt.details, actorId: 'director' } })).rejects.toThrow('OPERATION_INVALID_FIELDS')
    expect(() => canonicalJson({ amount: 0.1 })).toThrow('OPERATION_INTEGER_REQUIRED')
    expect(() => receiptOperationHash({ ...receipt, details: { ...receipt.details, amountKopecks: 12345 } })).toThrow('OPERATION_INVALID_AMOUNT')
    expect(authority.authenticateSession).not.toHaveBeenCalled()
  })

  it('validates separately allocated refund components and rejects extra or duplicate stages', () => {
    const refund: ReceiptOperation = {
      endpoint: 'client-refund.advance', projectId: 'project-1', commandKey: 'refund-key',
      details: { approvalId: 'approval-1', amountKopecks: '100', creditId: 'credit-1', creditRefundKopecks: '30',
        releases: [{ stageId: 'covered-stage', amountKopecks: '10' }],
        directRefunds: [{ stageId: 'paid-stage', amountKopecks: '70' }], description: null },
    }
    expect(receiptOperationHash(refund)).toMatch(/^[a-f0-9]{64}$/)
    expect(() => receiptOperationHash({ ...refund, details: { ...refund.details, creditRefundKopecks: '31' } })).toThrow('OPERATION_INVALID_ALLOCATIONS')
    expect(() => receiptOperationHash({ ...refund, details: { ...refund.details,
      directRefunds: [{ stageId: 'paid-stage', amountKopecks: '35' }, { stageId: 'paid-stage', amountKopecks: '35' }],
    } })).toThrow('OPERATION_INVALID_ALLOCATIONS')
  })

  it('fails closed without live authorization and never uses an unavailable signing key', async () => {
    const { authority, key } = fixture()
    vi.mocked(authority.authenticateSession).mockResolvedValueOnce(null)
    await expect(issueReceiptGrant(authority, 'invalid', receipt, () => now * 1000)).rejects.toThrow('GRANT_FORBIDDEN')
    vi.mocked(authority.isProjectAuthorized).mockResolvedValueOnce(false)
    await expect(issueReceiptGrant(authority, 'token', receipt, () => now * 1000)).rejects.toThrow('GRANT_FORBIDDEN')
    expect(authority.activeSigningKey).not.toHaveBeenCalled()
    for (const status of ['RETIRING', 'REVOKED'] as const) {
      key.status = status
      await expect(issueReceiptGrant(authority, 'token', receipt, () => now * 1000)).rejects.toThrow('GRANT_SIGNING_UNAVAILABLE')
    }
    key.status = 'ACTIVE'
    key.validUntil = now
    await expect(issueReceiptGrant(authority, 'token', receipt, () => now * 1000)).rejects.toThrow('GRANT_SIGNING_UNAVAILABLE')
    key.validUntil = now + 5
    const result = await issueReceiptGrant(authority, 'token', receipt, () => now * 1000)
    expect(JSON.parse(Buffer.from(result.payload, 'base64url').toString()).exp).toBe(now + 5)
    vi.mocked(authority.registerGrant).mockRejectedValueOnce(new Error('GRANT_REGISTRATION_DENIED'))
    await expect(issueReceiptGrant(authority, 'token', receipt, () => now * 1000)).rejects.toThrow('GRANT_REGISTRATION_DENIED')
  })
})
