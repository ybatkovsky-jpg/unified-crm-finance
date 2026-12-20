import { describe, expect, it } from 'vitest'
import { assertSubtaskAcyclic } from '../lib/db/org-projects'

const edge = (parentId: string, childId: string) => ({ parentId, childId })

describe('project subtask hierarchy', () => {
  it('accepts a new edge', () => expect(() => assertSubtaskAcyclic([], 'a', 'b')).not.toThrow())
  it('rejects self-link', () => expect(() => assertSubtaskAcyclic([], 'a', 'a')).toThrow())
  it('rejects reverse edge', () => expect(() => assertSubtaskAcyclic([edge('a', 'b')], 'b', 'a')).toThrow())
  it('rejects indirect cycle', () => expect(() => assertSubtaskAcyclic([edge('a', 'b'), edge('b', 'c')], 'c', 'a')).toThrow())
  it('allows repeated edge', () => expect(() => assertSubtaskAcyclic([edge('a', 'b')], 'a', 'b')).not.toThrow())
  it('allows branching', () => expect(() => assertSubtaskAcyclic([edge('a', 'b'), edge('a', 'c')], 'b', 'd')).not.toThrow())
  it('terminates on unrelated existing cycle', () => expect(() => assertSubtaskAcyclic([edge('b', 'c'), edge('c', 'b')], 'a', 'b')).not.toThrow())
})
