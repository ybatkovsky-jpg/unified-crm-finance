import { describe, expect, it } from 'vitest'
import { canActClaim, canAssignResponsible, canCreateClaim, canEditDraft, canReviewClaim, canViewClaim, CLAIM_STATUS_READ_ONLY, CLAIM_TRANSITIONS } from '@/lib/claims/policy'
import type { SessionUser } from '@/lib/auth/session'

const actor = (id: string, ...roles: SessionUser['roleCodes']): SessionUser => ({ id, email: `${id}@invalid`, name: id, roleCodes: roles, isActive: true })
const manager = actor('manager', 'manager_designer'), director = actor('director', 'director'), accountant = actor('accountant', 'accountant')
const project = { managerId: manager.id }
const baseClaim = { createdBy: manager.id, responsibleUserId: 'installer', operationStatus: 'DRAFT' as const, settlementStatus: 'NOT_REQUIRED' }

describe('FIN-D.2A claim policy', () => {
  it('scopes view by project manager/member and role all-project visibility', () => {
    expect(canViewClaim(manager, project, false)).toBe(true)
    expect(canViewClaim(manager, { managerId: 'other' }, false)).toBe(false)
    expect(canViewClaim(manager, { managerId: 'other' }, true)).toBe(true)
    expect(canViewClaim(accountant, { managerId: 'other' }, false)).toBe(true)
    expect(canViewClaim(actor('storekeeper', 'storekeeper'), { managerId: 'other' }, false)).toBe(false)
  })
  it('allows named operational roles to create only in visible projects; accountant is read-only', () => {
    expect(canCreateClaim(manager, project, false)).toBe(true)
    expect(canCreateClaim(actor('installer', 'installer'), project, true)).toBe(true)
    expect(canCreateClaim(actor('installer', 'installer'), project, false)).toBe(false)
    expect(canCreateClaim(accountant, project, false)).toBe(false)
  })
  it('enforces reviewer independence and director/admin-only review', () => {
    expect(canReviewClaim(director, { createdBy: manager.id, operationStatus: 'SUBMITTED' })).toBe(true)
    expect(canReviewClaim(manager, { createdBy: 'other', operationStatus: 'SUBMITTED' })).toBe(false)
    expect(canReviewClaim(director, { createdBy: director.id, operationStatus: 'SUBMITTED' })).toBe(false)
    expect(canReviewClaim(director, { createdBy: manager.id, operationStatus: 'DRAFT' })).toBe(false)
  })
  it('protects draft editing and responsible assignment by status and role', () => {
    expect(canEditDraft(manager, baseClaim)).toBe(true)
    expect(canEditDraft(actor('other', 'manager_designer'), baseClaim)).toBe(false)
    expect(canEditDraft(manager, { ...baseClaim, operationStatus: 'SUBMITTED' })).toBe(false)
    expect(canAssignResponsible(director, { createdBy: manager.id, operationStatus: 'APPROVED' })).toBe(true)
    expect(canAssignResponsible(manager, { createdBy: manager.id, operationStatus: 'RESOLVED' })).toBe(false)
    expect(canEditDraft(accountant, { ...baseClaim, responsibleUserId: accountant.id })).toBe(false)
  })
  it('allows only legal workflow transitions with the responsible/supervisor authorities', () => {
    expect(CLAIM_TRANSITIONS.submit).toEqual({ from: 'DRAFT', to: 'SUBMITTED' })
    expect(canActClaim(director, baseClaim, 'submit')).toBe(true)
    expect(canActClaim(manager, baseClaim, 'approve')).toBe(false)
    expect(canActClaim(director, { ...baseClaim, createdBy: director.id, operationStatus: 'SUBMITTED' }, 'approve')).toBe(false)
    expect(canActClaim(director, { ...baseClaim, operationStatus: 'SUBMITTED' }, 'approve')).toBe(true)
    expect(canActClaim(manager, { ...baseClaim, operationStatus: 'APPROVED' }, 'start')).toBe(false)
    expect(canActClaim(actor('installer', 'installer'), { ...baseClaim, operationStatus: 'APPROVED' }, 'start')).toBe(true)
    expect(canActClaim(director, { ...baseClaim, operationStatus: 'RESOLVED' }, 'close')).toBe(true)
    expect(canActClaim(manager, { ...baseClaim, operationStatus: 'IN_PROGRESS' }, 'cancel')).toBe(false)
    expect(canActClaim(accountant, { ...baseClaim, responsibleUserId: accountant.id, operationStatus: 'APPROVED' }, 'start')).toBe(false)
    expect(canActClaim(director, { ...baseClaim, operationStatus: 'REJECTED' }, 'cancel')).toBe(false)
    for (const status of ['REJECTED', 'CLOSED', 'CANCELLED'] as const) expect(CLAIM_STATUS_READ_ONLY.has(status)).toBe(true)
  })
})
