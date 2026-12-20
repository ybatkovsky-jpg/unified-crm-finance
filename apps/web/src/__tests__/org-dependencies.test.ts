import { describe, expect, it } from 'vitest'
import { assertDependencyAcyclic } from '../lib/db/org-projects'

const edge = (predecessorId: string, successorId: string) => ({ predecessorId, successorId })
describe('project task dependencies', () => {
  it('allows first dependency', () => expect(() => assertDependencyAcyclic([], 'a', 'b')).not.toThrow())
  it('rejects self-link', () => expect(() => assertDependencyAcyclic([], 'a', 'a')).toThrow())
  it('rejects reverse dependency', () => expect(() => assertDependencyAcyclic([edge('a', 'b')], 'b', 'a')).toThrow())
  it('rejects indirect cycle', () => expect(() => assertDependencyAcyclic([edge('a', 'b'), edge('b', 'c')], 'c', 'a')).toThrow())
  it('allows duplicate dependency', () => expect(() => assertDependencyAcyclic([edge('a', 'b')], 'a', 'b')).not.toThrow())
  it('allows multiple predecessors', () => expect(() => assertDependencyAcyclic([edge('a', 'c')], 'b', 'c')).not.toThrow())
  it('allows diamond graph', () => expect(() => assertDependencyAcyclic([edge('a', 'b'), edge('a', 'c'), edge('b', 'd')], 'c', 'd')).not.toThrow())
})
