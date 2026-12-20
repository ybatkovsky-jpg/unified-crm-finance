import type { ProcessGraph } from './process-graph'
export type NodeState = 'pending' | 'active' | 'done' | 'skipped'
export type Timer = { due: number; started: number; attempt: number }
export type RuntimeState = {
  timers?: Record<string, Timer>
  nodes: Record<string, NodeState>
  edges: Record<string, 'pending' | 'taken' | 'skipped'>
}
export function initialize(graph: ProcessGraph): RuntimeState {
  return advance(graph, {
    nodes: Object.fromEntries(graph.nodes.map((n) => [n.id, 'pending' as const])),
    edges: Object.fromEntries(graph.edges.map((e) => [e.id, 'pending' as const])),
  })
}
export function advance(graph: ProcessGraph, input: RuntimeState): RuntimeState {
  const state: RuntimeState = { ...input, nodes: { ...input.nodes }, edges: { ...input.edges } }
  let changed = true
  while (changed) {
    changed = false
    for (const node of graph.nodes) {
      if (state.nodes[node.id] !== 'pending') continue
      const incoming = graph.edges.filter(
        (e) =>
          e.target === node.id &&
          !(e.branch === 'no' && graph.nodes.some((n) => n.id === e.source && n.kind === 'result')),
      )
      if (incoming.some((e) => state.edges[e.id] === 'pending')) continue
      const skipped = node.kind !== 'start' && !incoming.some((e) => state.edges[e.id] === 'taken')
      const automatic =
        node.kind === 'start' || node.kind === 'end' || node.kind === 'fork' || node.kind === 'join'
      state.nodes[node.id] = skipped ? 'skipped' : automatic ? 'done' : 'active'
      if (skipped || automatic)
        for (const e of graph.edges.filter((e) => e.source === node.id))
          state.edges[e.id] = skipped ? 'skipped' : 'taken'
      changed = true
    }
  }
  return state
}
export function completeNode(
  graph: ProcessGraph,
  input: RuntimeState,
  id: string,
  choice?: 'yes' | 'no',
): RuntimeState {
  const node = graph.nodes.find((n) => n.id === id)
  if (!node || input.nodes[id] !== 'active') throw Error('Шаг не активен')
  const branch = node.kind === 'decision' || node.kind === 'result'
  if (branch && choice !== 'yes' && choice !== 'no') throw Error('Выберите Да или Нет')
  if (!branch && choice !== undefined) throw Error('Недопустимый вариант')
  const state: RuntimeState = { ...input, nodes: { ...input.nodes, [id]: 'done' }, edges: { ...input.edges } }
  for (const e of graph.edges.filter((e) => e.source === id))
    state.edges[e.id] = branch && e.branch !== choice ? 'skipped' : 'taken'
  if (node.kind === 'result' && choice === 'no') {
    const delay = graph.edges.find((e) => e.source === id && e.branch === 'no')!.target
    state.nodes[delay] = 'active'
    state.nodes[id] = 'pending'
    for (const e of graph.edges)
      if (e.source === delay || (e.source === id && e.branch === 'yes')) state.edges[e.id] = 'pending'
  }
  return advance(graph, state)
}
export function isComplete(state: RuntimeState) {
  return Object.values(state.nodes).every((s) => s === 'done' || s === 'skipped')
}
