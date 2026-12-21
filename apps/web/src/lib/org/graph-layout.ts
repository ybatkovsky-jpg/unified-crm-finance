import type { ProcessGraph } from './process-graph'

// Keep the task, delay and result on the forward path. The polling edge is
// drawn separately and never increases the depth of its own delay.
export function arrangeGraph(graph: ProcessGraph): ProcessGraph {
  const nodes = new Map(graph.nodes.map((n) => [n.id, n]))
  const incoming = new Map(graph.nodes.map((n) => [n.id, 0]))
  const outgoing = new Map(graph.nodes.map((n) => [n.id, [] as string[]]))
  for (const edge of graph.edges) {
    const from = nodes.get(edge.source)
    const to = nodes.get(edge.target)
    if (!from || !to) continue
    if (from.kind === 'result' && edge.branch === 'no' && to.kind === 'delay') continue
    outgoing.get(from.id)!.push(to.id)
    incoming.set(to.id, incoming.get(to.id)! + 1)
  }
  const queue = graph.nodes.filter((n) => !incoming.get(n.id)).map((n) => n.id)
  const depth = new Map(queue.map((id) => [id, 0]))
  const columns: string[][] = []
  for (const id of queue) {
    const level = depth.get(id)!
    ;(columns[level] ??= []).push(id)
    for (const next of outgoing.get(id)!) {
      depth.set(next, Math.max(depth.get(next) ?? 0, level + 1))
      const count = incoming.get(next)! - 1
      incoming.set(next, count)
      if (!count) queue.push(next)
    }
  }
  if (queue.length !== graph.nodes.length)
    throw Error('Уберите цикл. Возврат разрешён через задержку после проверки результата.')
  const height = Math.max(0, ...columns.map((column) => column.length))
  const row = new Map<string, number>()
  columns.forEach((column) => column.forEach((id, i) => row.set(id, i + (height - column.length) / 2)))
  return {
    ...graph,
    nodes: graph.nodes.map((n) => ({ ...n, x: depth.get(n.id)! * 288, y: row.get(n.id)! * 216 })),
  }
}

export function copyGraph(title: string, graph: ProcessGraph) {
  const suffix = ' — копия'
  return { title: title.trim().slice(0, 200 - suffix.length) + suffix, graph: structuredClone(graph) }
}
