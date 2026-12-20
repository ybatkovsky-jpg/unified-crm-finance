import { describe, expect, it } from 'vitest'
import { canContribute, messageText, documentName } from '../lib/org/project-collaboration'
describe('project collaboration validation', () => {
  it('allows management', () => expect(canContribute(true)).toBe(true))
  it('allows lead', () => expect(canContribute(false, 'lead')).toBe(true))
  it('allows executor', () => expect(canContribute(false, 'executor')).toBe(true))
  it('denies observer writes', () => expect(canContribute(false, 'observer')).toBe(false))
  it('denies outsider writes', () => expect(canContribute(false)).toBe(false))
  it('trims messages', () => expect(messageText(' hello ')).toBe('hello'))
  it('rejects blank messages', () => expect(messageText('  ')).toBeNull())
  it('rejects nonstring messages', () => expect(messageText({})).toBeNull())
  it('rejects oversized messages', () => expect(messageText('a'.repeat(4001))).toBeNull())
  it('sanitizes separators and controls', () => expect(documentName('a/b\\c\n.txt')).toBe('a_b_c_.txt'))
  it('limits document names', () => expect(documentName('a'.repeat(300))).toHaveLength(180))
})
