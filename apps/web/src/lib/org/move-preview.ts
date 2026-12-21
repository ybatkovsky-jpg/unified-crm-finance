import type { DepartmentData, FunctionData } from '@/lib/api/org'
import { hierarchy, subtree, withParents } from './tree'

export function movePreview(
  departments: DepartmentData[],
  functions: FunctionData[],
  kind: 'department' | 'function',
  id: string,
  parentId: string | null,
  targetDepartmentId?: string,
) {
  const department = kind === 'department'
  const root = department ? departments.find((d) => d.id === id) : functions.find((f) => f.id === id)
  if (!root) return
  const sourceId = department ? undefined : functions.find((f) => f.id === id)?.departmentId
  const targetId = targetDepartmentId ?? sourceId
  if ((root.parentId ?? null) === parentId && sourceId === targetId) return
  const branch = department ? subtree(departments, id) : []
  const ids = new Set(branch.map((d) => d.id))
  const moved = department ? functions.filter((f) => ids.has(f.departmentId)) : subtree(functions, id)
  const members = moved.flatMap((f) => f.FunctionAssignment ?? [])
  function path(rows: DepartmentData[], key?: string | null) {
    const row = rows.find((r) => r.id === key)
    return row ? withParents(rows, [row]).map((r) => r.name) : []
  }
  function location(dept?: string, parent?: string | null) {
    const parts = department
      ? path(departments, parent)
      : [...path(departments, dept), ...path(functions, parent)]
    return parts.length ? parts.join(' → ') : 'Напрямую в компании'
  }
  return {
    from: location(sourceId, root.parentId),
    to: location(targetId, parentId),
    departments: hierarchy(branch).ordered.filter((d) => d.id !== id),
    functions: hierarchy(moved).ordered,
    assignments: members.length,
    employees: new Set(members.map((m) => m.userId)).size,
  }
}
