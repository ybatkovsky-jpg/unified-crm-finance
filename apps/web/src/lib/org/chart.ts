import type { DepartmentData, FunctionData } from '@/lib/api/org'

import { withParents } from './tree'

export function missingRoles(fn: FunctionData) {
  const members = fn.FunctionAssignment ?? []
  return (['head', 'responsible'] as const).filter(role => !members.some(a => a.role === role))
}

const normalize = (s: string) => s.toLocaleLowerCase('ru').replaceAll('ё', 'е').trim()

// chartBranches returns parents before their children. Only top-level departments
// consume a page slot, so a connection never crosses the page boundary.
export function chartPage<T extends { department: DepartmentData }>(
  matches: T[], columns: number, page: number, overview: boolean, collapsed: string[], focus?: string,
) {
  const folded = new Set(collapsed)
  const rootIndex = new Map<string, number>()
  const hidden = new Set<string>()
  let count = 0
  for (const { department: { id, parentId } } of matches) {
    const parent = parentId ? rootIndex.get(parentId) : undefined
    rootIndex.set(id, parent ?? count++)
    if (parentId && (folded.has(parentId) || hidden.has(parentId))) hidden.add(id)
  }
  const target = focus ? rootIndex.get(focus) : undefined
  const last = Math.max(0, Math.ceil(count / columns) - 1)
  const current = target === undefined ? Math.min(page, last) : Math.floor(target / columns)
  const offset = current * columns
  const visible = matches.filter(({ department: { id } }) => {
    const index = rootIndex.get(id)!
    return !hidden.has(id) && (overview || (index >= offset && index < offset + columns))
  })
  return { visible, current, offset, last, count }
}

export function chartBranches(departments: DepartmentData[], functions: FunctionData[], search: string, vacant: boolean) {
  const term = normalize(search)
  const matches = departments.flatMap(department => {
    const matchesDepartment = normalize(department.name).includes(term)
    const items = functions.filter(fn => fn.departmentId === department.id &&
      (!vacant || missingRoles(fn).length > 0) &&
      (matchesDepartment || normalize(fn.name).includes(term) || normalize(fn.profile?.result ?? '').includes(term) ||
        fn.FunctionAssignment?.some(a => normalize([a.User.name, a.User.email].join(' ')).includes(term))))
    return items.length || (matchesDepartment && !vacant) ? [{ department, functions: withParents(functions, items) }] : []
  })
  return withParents(departments, matches.map(m => m.department)).map(department =>
    matches.find(m => m.department.id === department.id) ?? { department, functions: [] as FunctionData[] })
}
