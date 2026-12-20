import { describe, it, expect } from 'vitest'
import type { Task } from '@prisma/client'
import {
  transition,
  initialControl,
  assertControlledPatch,
  participantView,
  ControlDenied,
} from '@/lib/db/task-control'
import { ConflictError, ValidationError } from '@/lib/db/errors'

const task = { assigneeId: 'worker', createdBy: 'author', status: 'todo' }
const pending = {
  requiresAcceptance: true,
  requiresReview: true,
  phase: 'pending',
  acceptedBy: null,
  reviewerId: 'boss',
}
const working = { ...pending, acceptedBy: 'worker', phase: 'working' }
const review = { ...working, phase: 'review' }

describe('ORG-03B', () => {
  it('keeps ordinary tasks outside control', () => {
    expect(initialControl({}, null, 'a')).toBeUndefined()
    expect(() => assertControlledPatch(null, { status: 'done' }, false)).not.toThrow()
  })
  it('defaults review to the creator', () => {
    expect(initialControl({ type: 'org', requiresReview: true }, 'worker', 'author')).toMatchObject({
      reviewerId: 'author',
      phase: 'working',
    })
  })
  it.each([
    { requiresReview: 'true' },
    { requiresAcceptance: 1 },
    { requiresReview: true, reviewerId: 'worker' },
    { reviewerId: 'boss' },
  ])('rejects invalid flags %j', (options) => {
    expect(() => initialControl({ type: 'org', ...options }, 'worker', 'a')).toThrow(ValidationError)
  })
  it('rejects missing executor and non-org control', () => {
    expect(() => initialControl({ type: 'org', requiresAcceptance: true }, null, 'a')).toThrow()
    expect(() => initialControl({ type: 'general', requiresReview: true }, 'worker', 'a')).toThrow()
  })
  it('requires acceptance before submission and prevents replay', () => {
    expect(() => transition(task, pending, 'worker', false, 'submit', 'ok')).toThrow(ConflictError)
    expect(transition(task, pending, 'worker', false, 'accept').phase).toBe('working')
    expect(() => transition(task, working, 'worker', false, 'accept')).toThrow(ConflictError)
  })
  it.each(['accept', 'submit', 'finish', 'approve', 'return'])('denies observer %s', (action) => {
    expect(() => transition(task, review, 'watcher', false, action, 'text')).toThrow(ControlDenied)
  })
  it('rejects self-approval even by director and rejects unrelated checker', () => {
    expect(() => transition(task, review, 'worker', true, 'approve')).toThrow(ControlDenied)
    expect(() => transition(task, review, 'author', false, 'approve')).toThrow(ControlDenied)
    expect(transition(task, review, 'director', true, 'approve').status).toBe('done')
  })
  it('requires comments and allows corrections', () => {
    expect(() => transition(task, working, 'worker', false, 'submit', ' ')).toThrow(ValidationError)
    expect(() => transition(task, review, 'boss', false, 'return', ' ')).toThrow(ValidationError)
    const returned = transition(task, review, 'boss', false, 'return', 'fix')
    expect(
      transition(task, { ...working, phase: returned.phase }, 'worker', false, 'submit', ' fixed '),
    ).toMatchObject({ phase: 'review', comment: 'fixed' })
    expect(transition(task, review, 'boss', false, 'approve').status).toBe('done')
    expect(() => transition({ ...task, status: 'done' }, review, 'boss', false, 'approve')).toThrow(
      ConflictError,
    )
  })
  it('allows finish only without review', () => {
    expect(transition(task, { ...working, requiresReview: false }, 'worker', false, 'finish').status).toBe(
      'done',
    )
    expect(() => transition(task, working, 'worker', false, 'finish')).toThrow(ConflictError)
  })
  it('protects status and freezes submitted checklist', () => {
    for (const patch of [
      { status: 'done' },
      { status: { set: 'done' } },
      { assigneeId: 'other' },
      { type: 'general' },
    ])
      expect(() => assertControlledPatch(working, patch, true)).toThrow()
    expect(() => assertControlledPatch(working, { checkedItems: [0] }, true)).not.toThrow()
    expect(() => assertControlledPatch(review, { checkedItems: [0] }, true)).toThrow()
    expect(() => assertControlledPatch(working, { checkedItems: [0] }, false)).toThrow()
  })
  it('projects only task content to observers', () => {
    const row = {
      ...task,
      id: 't',
      dealId: 'private',
      projectId: 'private',
      contactId: 'private',
      Deal: { amount: 45 },
      observers: [{ userId: 'watcher' }],
      checklist: ['one'],
      control: review,
    } as unknown as Task & { observers: { userId: string }[] }
    const view = participantView(row, 'watcher', false)
    expect(view).toMatchObject({
      checklist: ['one'],
      permissions: { readOnly: true, watching: true, review: false },
    })
    for (const key of ['Deal', 'dealId', 'projectId', 'contactId', 'observers'])
      expect(view).not.toHaveProperty(key)
  })
})
