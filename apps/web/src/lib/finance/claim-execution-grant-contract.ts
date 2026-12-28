import { createHash } from 'node:crypto'
import { canonicalJson } from './receipt-grant-contract'

/** Separate signed-grant operation type for FIN-D.3A claim settlement execution. */
export interface ClaimExecutionOperation {
  endpoint: 'claim-settlement.execute'
  projectId: string
  commandKey: string
  details: {
    claimId: string
    settlementId: string
    expectedVersion: number
    businessDate: string
    snapshotHash: string
  }
}

export interface ClaimExecutionGrantPayload {
  iss: 'crm-auth-broker'
  aud: 'claim_settlement_execute_rpc'
  jti: string
  sub: string
  sidHash: string
  operationHash: string
  iat: number
  nbf: number
  exp: number
  keyVersion: string
}

/** Payload and HMAC are base64url strings. PostgreSQL verifies the original bytes. */
export interface ClaimExecutionGrant { payload: string; mac: string }

export const CLAIM_EXECUTION_AUDIENCE = 'claim_settlement_execute_rpc' as const
export const CLAIM_SETTLEMENT_EXECUTE_ENDPOINT = 'claim-settlement.execute' as const
export const CLAIM_EXECUTION_COMMAND_PREFIX = 'claim-settlement-execute:' as const

const isText = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= max && value.trim() === value
const isDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const date = new Date(Date.UTC(y, m - 1, d))
  return y >= 2000 && y <= 9999 && date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d
}

function assertOperation(operation: ClaimExecutionOperation) {
  if (!operation || typeof operation !== 'object' || Array.isArray(operation) ||
      Object.keys(operation).sort().join(',') !== 'commandKey,details,endpoint,projectId' ||
      operation.endpoint !== CLAIM_SETTLEMENT_EXECUTE_ENDPOINT ||
      !isText(operation.projectId, 128) ||
      !isText(operation.commandKey, 300) ||
      !operation.commandKey.startsWith(CLAIM_EXECUTION_COMMAND_PREFIX) ||
      !operation.details || typeof operation.details !== 'object' || Array.isArray(operation.details) ||
      Object.keys(operation.details).sort().join(',') !== 'businessDate,claimId,expectedVersion,settlementId,snapshotHash' ||
      !isText(operation.details.claimId, 128) ||
      !isText(operation.details.settlementId, 128) ||
      !Number.isSafeInteger(operation.details.expectedVersion) || operation.details.expectedVersion < 1 || operation.details.expectedVersion > 2_147_483_647 ||
      !isDate(operation.details.businessDate) ||
      typeof operation.details.snapshotHash !== 'string' || !/^[0-9a-f]{64}$/.test(operation.details.snapshotHash)) {
    throw new Error('OPERATION_INVALID')
  }
}

export function canonicalClaimExecutionOperation(operation: ClaimExecutionOperation): string {
  assertOperation(operation)
  return canonicalJson({
    endpoint: operation.endpoint,
    projectId: operation.projectId,
    commandKey: operation.commandKey,
    details: operation.details,
  })
}

export function claimExecutionOperationHash(operation: ClaimExecutionOperation): string {
  return createHash('sha256').update(canonicalClaimExecutionOperation(operation), 'utf8').digest('hex')
}

/** Must match crm_finance_guard.authorize_claim_settlement_execution exactly. */
export function claimExecutionRequestHash(input: {
  claimId: string; settlementId: string; expectedVersion: number; businessDate: string; snapshotHash: string
}): string {
  const value = `CLAIM_SETTLEMENT_EXECUTE|${input.claimId}|${input.settlementId}|${input.expectedVersion}|${input.businessDate}|${input.snapshotHash}`
  return createHash('sha256').update(value, 'utf8').digest('hex')
}
