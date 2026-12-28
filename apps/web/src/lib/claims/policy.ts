import type { SessionUser } from '@/lib/auth/session'

/** FIN-D.2A operational claim policy. Financial settlement authority is added by D.3+. */
export type ClaimAccessProject = { managerId: string | null }
export type ClaimStatus = 'DRAFT' | 'SUBMITTED' | 'APPROVED' | 'REJECTED' | 'IN_PROGRESS' | 'RESOLVED' | 'CLOSED' | 'CANCELLED'
export type ClaimAction = 'assign' | 'submit' | 'approve' | 'reject' | 'start' | 'resolve' | 'close' | 'cancel'

const SUPERVISORS = new Set(['admin', 'director'])
const CLAIM_VIEW_ALL = new Set(['admin', 'director', 'accountant', 'technologist', 'supply'])
const CLAIM_CREATORS = new Set(['admin', 'director', 'manager_designer', 'technologist', 'supply', 'installer', 'storekeeper'])
export const OPERATIONAL_CLAIM_LINE_KINDS = ['ADDITIONAL_MATERIAL', 'ADDITIONAL_PRODUCTION', 'ADDITIONAL_DELIVERY', 'ADDITIONAL_INSTALLATION'] as const
export const FINANCIAL_CLAIM_LINE_KINDS = ['REVENUE_CORRECTION', 'COST_CORRECTION', 'CLIENT_COMPENSATION', 'SUPPLIER_RECOVERY', 'STOCK_RETURN'] as const
const readable = new Set<ClaimStatus>(['DRAFT', 'SUBMITTED', 'APPROVED', 'IN_PROGRESS', 'RESOLVED'])
const assignable = new Set<ClaimStatus>(['DRAFT', 'SUBMITTED', 'APPROVED', 'IN_PROGRESS'])
const cancellable = new Set<ClaimStatus>(['DRAFT', 'SUBMITTED', 'APPROVED'])

export function isClaimSupervisor(actor: Pick<SessionUser, 'roleCodes'>) {
  return actor.roleCodes.some(role => SUPERVISORS.has(role))
}
/** FIN-D.1 policy: only a director may decide a claim (D.2A financial lines stay DRAFT). */
export function isClaimDirector(actor: Pick<SessionUser, 'roleCodes' | 'isActive'>) {
  return actor.isActive && actor.roleCodes.includes('director')
}
export function canViewAllClaims(actor: SessionUser) {
  return actor.isActive && actor.roleCodes.some(role => CLAIM_VIEW_ALL.has(role))
}
function canOperateClaim(actor: SessionUser) {
  return actor.isActive && actor.roleCodes.some(role => CLAIM_CREATORS.has(role))
}

export function canViewClaim(actor: SessionUser, project: ClaimAccessProject, isActiveMember: boolean) {
  return actor.isActive && (canViewAllClaims(actor) || project.managerId === actor.id || isActiveMember)
}

export function canCreateClaim(actor: SessionUser, project: ClaimAccessProject, isActiveMember: boolean) {
  return canOperateClaim(actor) && canViewClaim(actor, project, isActiveMember)
}

export function canEditDraft(actor: SessionUser, claim: { createdBy: string; responsibleUserId: string | null; operationStatus: ClaimStatus }) {
  return canOperateClaim(actor) && claim.operationStatus === 'DRAFT' &&
    (isClaimSupervisor(actor) || claim.createdBy === actor.id || claim.responsibleUserId === actor.id)
}

export function canAssignResponsible(actor: SessionUser, claim: { createdBy: string; operationStatus: ClaimStatus }) {
  return canOperateClaim(actor) && assignable.has(claim.operationStatus) && (isClaimSupervisor(actor) || claim.createdBy === actor.id)
}

/** Reviewer independence: only director and never the author of the claim; applies to approve and reject. */
export function canReviewClaim(actor: SessionUser, claim: { createdBy: string; operationStatus: ClaimStatus }) {
  return canOperateClaim(actor) && claim.operationStatus === 'SUBMITTED' && isClaimDirector(actor) && claim.createdBy !== actor.id
}

export function canActClaim(actor: SessionUser, claim: {
  createdBy: string; responsibleUserId: string | null; operationStatus: ClaimStatus; settlementStatus: string
}, action: ClaimAction) {
  if (!canOperateClaim(actor)) return false
  if (action === 'assign') return canAssignResponsible(actor, claim)
  if (action === 'approve' || action === 'reject') return canReviewClaim(actor, claim)
  if (action === 'submit') return claim.operationStatus === 'DRAFT' &&
    (isClaimSupervisor(actor) || claim.createdBy === actor.id || claim.responsibleUserId === actor.id)
  if (action === 'start') return claim.operationStatus === 'APPROVED' &&
    (isClaimSupervisor(actor) || claim.responsibleUserId === actor.id)
  if (action === 'resolve') return claim.operationStatus === 'IN_PROGRESS' &&
    (isClaimSupervisor(actor) || claim.responsibleUserId === actor.id)
  if (action === 'close') return claim.operationStatus === 'RESOLVED' && isClaimSupervisor(actor)
  if (action === 'cancel') return cancellable.has(claim.operationStatus) &&
    (isClaimSupervisor(actor) || claim.createdBy === actor.id)
  return false
}

export const CLAIM_STATUS_READ_ONLY = new Set<ClaimStatus>(['REJECTED', 'CLOSED', 'CANCELLED'])
export const CLAIM_TRANSITIONS: Record<Exclude<ClaimAction, 'assign' | 'cancel'>, { from: ClaimStatus; to: ClaimStatus }> = {
  submit: { from: 'DRAFT', to: 'SUBMITTED' },
  approve: { from: 'SUBMITTED', to: 'APPROVED' },
  reject: { from: 'SUBMITTED', to: 'REJECTED' },
  start: { from: 'APPROVED', to: 'IN_PROGRESS' },
  resolve: { from: 'IN_PROGRESS', to: 'RESOLVED' },
  close: { from: 'RESOLVED', to: 'CLOSED' },
}
export function isReadableClaimStatus(status: string): status is ClaimStatus { return readable.has(status as ClaimStatus) }
