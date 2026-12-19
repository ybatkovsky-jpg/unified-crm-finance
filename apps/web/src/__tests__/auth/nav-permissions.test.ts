import { describe, expect, it } from 'vitest'
import { canShowNavPath, visibleNavSections } from '@/components/layout/nav-config'

const reports = ['/analytics/funnel','/analytics/margin','/analytics/team','/analytics/procurement']
describe('shell navigation visibility', () => {
  it.each([
    ['admin', reports],
    ['director', reports],
    ['manager_designer', ['/analytics/funnel','/analytics/margin']],
    ['technologist', []],
    ['supply', ['/analytics/margin','/analytics/procurement']],
    ['installer', []],
    ['accountant', ['/analytics/margin']],
    ['storekeeper', []],
  ] as const)('matches existing report permissions for %s', (role, expected) => {
    expect(reports.filter(href => canShowNavPath(href,[role]))).toEqual(expected)
  })
  it.each(['technologist','installer','supply'])('keeps orders accessible for project-only role %s', role => {
    const group = visibleNavSections([role]).find(s=>s.id==='crm')
    expect(group?.label).toBe('Заказы')
    expect(group?.children.map(c=>c.href)).toEqual(['/projects'])
  })
  it('does not expose forbidden sections to a storekeeper', () => {
    expect(visibleNavSections(['storekeeper']).map(s=>s.id)).toEqual(['tasks','calendar','org','procurement','learning'])
  })
  it('merges permissions for multiple roles and rejects unknown roles', () => {
    expect(canShowNavPath('/analytics/funnel',['installer','manager_designer'])).toBe(true)
    expect(canShowNavPath('/analytics/team',['installer','unknown'])).toBe(false)
    expect(visibleNavSections([])).toEqual([])
  })
})
