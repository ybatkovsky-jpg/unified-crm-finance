export type Item = { id: string; parentId?: string | null }

export function subtree<T extends Item>(items: T[], id: string) {
  const ids = new Set([id])
  for (const key of ids) for (const item of items) if (item.parentId === key) ids.add(item.id)
  return items.filter((item) => ids.has(item.id))
}

export function hierarchy<T extends Item>(rows: T[]) {
  const children = new Map<string, T[]>()
  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const item of rows) {
    const key = item.parentId && byId.has(item.parentId) ? item.parentId : ''
    const group = children.get(key) ?? []
    group.push(item)
    children.set(key, group)
  }
  const ordered: T[] = []
  const depth = new Map<string, number>()
  function visit(key: string, level: number) {
    for (const item of children.get(key) ?? []) {
      if (depth.has(item.id)) continue
      ordered.push(item)
      depth.set(item.id, level)
      visit(item.id, level + 1)
    }
  }
  visit('', 0)
  return { ordered, depth, children, byId }
}

export function withParents<T extends Item>(items: T[], selected: T[]) {
  const { ordered, byId } = hierarchy(items)
  const ids = new Set(selected.map((item) => item.id))
  for (const id of ids) {
    const parent = byId.get(id)?.parentId
    if (parent) ids.add(parent)
  }
  return ordered.filter((item) => ids.has(item.id))
}
