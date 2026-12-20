import { describe, expect, it } from 'vitest'
import type { FunctionData } from '@/lib/api/org'
import { chartBranches, missingRoles } from '@/lib/org/chart'

const departments = [
  { id: 'a', name: 'Производство', description: null },
  { id: 'b', name: 'Продажи', description: null },
]
const fn: FunctionData = {
  id: '1', name: 'Сборка', departmentId: 'a', description: null,
  FunctionAssignment: [{
    role: 'head', functionId: '1', userId: 'u', id: 'h',
    User: { id: 'u', name: 'Ёлкин', email: 'test@example.org' },
  }],
}

describe('Поиск по структуре', () => {
  it.each([' елКИН ', 'test@', 'СБОР', 'производ'])('находит сотрудника, отдел и функцию по %s', term => {
    expect(chartBranches(departments, [fn], term, false)).toEqual([{ department: departments[0], functions: [fn] }])
  })
  it('показывает пустые отделы отдельно от вакансий', () => {
    expect(chartBranches(departments, [fn], '', false)).toHaveLength(2)
    expect(chartBranches(departments, [fn], '', true)).toHaveLength(1)
    expect(missingRoles(fn)).toEqual(['responsible'])
    expect(missingRoles({ ...fn, FunctionAssignment: [] })).toEqual(['head', 'responsible'])
  })
})
