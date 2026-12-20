import type { DepartmentData, FunctionData } from '@/lib/api/org'

import { withParents } from './tree'

export function missingRoles(fn: FunctionData) {
  const members = fn.FunctionAssignment ?? []
  return (['head', 'responsible'] as const).filter(role => !members.some(a => a.role === role))
}

const normalize = (s: string) => s.toLocaleLowerCase('ru').replaceAll('ё', 'е').trim()

export function chartBranches(departments: DepartmentData[], functions: FunctionData[], search: string, vacant: boolean) {
  const term = normalize(search)
  const matches = departments.flatMap(department => {
    const matchesDepartment = normalize(department.name).includes(term)
    const items = functions.filter(fn => fn.departmentId === department.id &&
      (!vacant || missingRoles(fn).length > 0) &&
      (matchesDepartment || normalize(fn.name).includes(term) ||
        fn.FunctionAssignment?.some(a => normalize([a.User.name, a.User.email].join(' ')).includes(term))))
    return items.length || (matchesDepartment && !vacant) ? [{ department, functions: withParents(functions, items) }] : []
  })
  return withParents(departments, matches.map(m => m.department)).map(department =>
    matches.find(m => m.department.id === department.id) ?? { department, functions: [] as FunctionData[] })
}
