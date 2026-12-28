import { createHash, createHmac, randomUUID } from 'node:crypto'
import type { SessionUser } from '@/lib/auth/session'
import { canRecordFinance } from '@/lib/auth/permissions'
import { hasSection } from '@/lib/auth/roles'
import { receiptOperationHash, type ReceiptOperation, type ReceiptOperationGrant, type ReceiptGrantPayload } from '@/lib/finance/receipt-grant-contract'
import { CLAIM_EXECUTION_AUDIENCE, claimExecutionOperationHash, type ClaimExecutionGrant, type ClaimExecutionGrantPayload, type ClaimExecutionOperation } from '@/lib/finance/claim-execution-grant-contract'

export interface GrantSigningKey {
  version: string
  material: Buffer
  status: 'ACTIVE' | 'RETIRING' | 'REVOKED'
  validFrom: number
  validUntil: number
}

/** The issuer must run with a session authority and signing key outside web runtime control. */
export interface TrustedGrantAuthority {
  authenticateSession(token: string): Promise<(SessionUser & { expiresAtSeconds: number }) | null>
  activeSigningKey(): Promise<GrantSigningKey | null>
  isProjectAuthorized(actor: SessionUser, projectId: string): Promise<boolean>
  registerGrant(grant: ReceiptOperationGrant): Promise<void>
  registerClaimExecutionGrant(grant: ClaimExecutionGrant): Promise<void>
}

export const RECEIPT_GRANT_TTL_SECONDS = 30

export async function issueReceiptGrant(
  authority: TrustedGrantAuthority,
  sessionToken: string,
  operation: ReceiptOperation,
  clock: () => number = Date.now,
): Promise<ReceiptOperationGrant> {
  if (!sessionToken || typeof sessionToken !== 'string') throw new Error('GRANT_UNAUTHORIZED')
  const operationHash = receiptOperationHash(operation)
  const actor = await authority.authenticateSession(sessionToken)
  if (!actor?.isActive || !canRecordFinance(actor) || !hasSection(actor.roleCodes, 'finance') ||
      !await authority.isProjectAuthorized(actor, operation.projectId)) throw new Error('GRANT_FORBIDDEN')

  const key = await authority.activeSigningKey()
  const now = Math.floor(clock() / 1000)
  if (!key || key.status !== 'ACTIVE' || !Buffer.isBuffer(key.material) || key.material.length < 32 || !key.version ||
      !Number.isSafeInteger(key.validFrom) || !Number.isSafeInteger(key.validUntil) ||
      !Number.isSafeInteger(actor.expiresAtSeconds) || actor.expiresAtSeconds <= now ||
      !Number.isSafeInteger(now) || now < key.validFrom || now >= key.validUntil) {
    throw new Error('GRANT_SIGNING_UNAVAILABLE')
  }
  const payload: ReceiptGrantPayload = {
    iss: 'crm-auth-broker',
    aud: 'finance_receipt_rpc',
    jti: randomUUID(),
    sub: actor.id,
    sidHash: createHash('sha256').update(sessionToken, 'utf8').digest('hex'),
    operationHash,
    iat: now,
    nbf: now,
    exp: Math.min(now + RECEIPT_GRANT_TTL_SECONDS, key.validUntil, actor.expiresAtSeconds),
    keyVersion: key.version,
  }
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
  const grant = {
    payload: bytes.toString('base64url'),
    mac: createHmac('sha256', key.material).update(bytes).digest('base64url'),
  }
  await authority.registerGrant(grant)
  return grant
}

/**
 * FIN-D.3A: claim settlement execution grant. Strictly accountant-only; the DB RPC
 * rechecks the live session, role and independence from the approver under locks.
 */
export async function issueClaimExecutionGrant(
  authority: TrustedGrantAuthority,
  sessionToken: string,
  operation: ClaimExecutionOperation,
  clock: () => number = Date.now,
): Promise<ClaimExecutionGrant> {
  if (!sessionToken || typeof sessionToken !== 'string') throw new Error('GRANT_UNAUTHORIZED')
  const operationHash = claimExecutionOperationHash(operation)
  const actor = await authority.authenticateSession(sessionToken)
  if (!actor?.isActive || !actor.roleCodes.includes('accountant') || !hasSection(actor.roleCodes, 'finance') ||
      !await authority.isProjectAuthorized(actor, operation.projectId)) throw new Error('GRANT_FORBIDDEN')

  const key = await authority.activeSigningKey()
  const now = Math.floor(clock() / 1000)
  if (!key || key.status !== 'ACTIVE' || !Buffer.isBuffer(key.material) || key.material.length < 32 || !key.version ||
      !Number.isSafeInteger(key.validFrom) || !Number.isSafeInteger(key.validUntil) ||
      !Number.isSafeInteger(actor.expiresAtSeconds) || actor.expiresAtSeconds <= now ||
      !Number.isSafeInteger(now) || now < key.validFrom || now >= key.validUntil) {
    throw new Error('GRANT_SIGNING_UNAVAILABLE')
  }
  const payload: ClaimExecutionGrantPayload = {
    iss: 'crm-auth-broker',
    aud: CLAIM_EXECUTION_AUDIENCE,
    jti: randomUUID(),
    sub: actor.id,
    sidHash: createHash('sha256').update(sessionToken, 'utf8').digest('hex'),
    operationHash,
    iat: now,
    nbf: now,
    exp: Math.min(now + RECEIPT_GRANT_TTL_SECONDS, key.validUntil, actor.expiresAtSeconds),
    keyVersion: key.version,
  }
  const bytes = Buffer.from(JSON.stringify(payload), 'utf8')
  const grant = {
    payload: bytes.toString('base64url'),
    mac: createHmac('sha256', key.material).update(bytes).digest('base64url'),
  }
  await authority.registerClaimExecutionGrant(grant)
  return grant
}
