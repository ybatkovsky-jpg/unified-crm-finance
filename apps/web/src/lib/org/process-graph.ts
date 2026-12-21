import { initialize, completeNode, isComplete } from './process-graph-runtime'
export type GraphNode = {
  id: string
  kind: 'start' | 'task' | 'decision' | 'end' | 'fork' | 'join' | 'delay' | 'result'
  recipientUserId?: string
  reviewerUserId?: string
  recipient?: 'head' | 'responsible'
  minutes?: number
  taskId?: string
  timeoutMinutes?: number
  condition?: 'approved' | 'submitted'
  title: string
  x: number
  y: number
  functionId?: string
  hours?: number
  description?: string
  checklist?: string[]
  requireChecklist?: boolean
}
export type GraphEdge = { id: string; source: string; target: string; branch?: 'yes' | 'no' }
export type ProcessGraph = { nodes: GraphNode[]; edges: GraphEdge[] }
export function validateGraph(raw: unknown): ProcessGraph {
  const g = raw as ProcessGraph
  if (
    !g ||
    !Array.isArray(g.nodes) ||
    !Array.isArray(g.edges) ||
    g.nodes.length < 2 ||
    g.nodes.length > 100 ||
    g.edges.length > 200
  )
    throw Error('Некорректный граф')
  const ids = new Set<string>(),
    edgeIds = new Set<string>()
  for (const n of g.nodes) {
    if (
      !n ||
      typeof n.id !== 'string' ||
      !n.id ||
      n.id in Object.prototype ||
      ids.has(n.id) ||
      !['start', 'task', 'decision', 'end', 'fork', 'join', 'delay', 'result'].includes(n.kind) ||
      typeof n.title !== 'string' ||
      !n.title.trim() ||
      n.title.length > 200 ||
      !Number.isFinite(n.x) ||
      !Number.isFinite(n.y)
    )
      throw Error('Некорректный блок')
    if (
      n.kind === 'task' &&
      (typeof n.functionId !== 'string' ||
        !n.functionId.trim() ||
        !Number.isInteger(n.hours) ||
        n.hours! < 1 ||
        n.hours! > 720)
    )
      throw Error('Укажите функцию и срок поручения')
    if (n.kind === 'task' && n.recipient !== undefined && !['responsible', 'head'].includes(n.recipient))
      throw Error('Выберите роль получателя')
    if (n.kind === 'task') {
      for (const id of [n.recipientUserId, n.reviewerUserId]) {
        if (id !== undefined && (typeof id !== 'string' || !id.trim() || id.length > 200))
          throw Error('Выберите сотрудника из списка')
      }
      if (n.reviewerUserId && n.recipient === 'head') throw Error('Работу руководителя согласует инициатор')
      if (n.recipientUserId && n.recipientUserId === n.reviewerUserId)
        throw Error('Исполнитель и согласующий должны быть разными сотрудниками')
      if (n.description !== undefined && (typeof n.description !== 'string' || n.description.length > 4000))
        throw Error('Описание поручения не должно превышать 4000 символов')
      if (
        n.checklist !== undefined &&
        (!Array.isArray(n.checklist) ||
          n.checklist.length > 50 ||
          n.checklist.some((item) => typeof item !== 'string' || !item.trim() || item.length > 300))
      )
        throw Error('В чек-листе допустимо до 50 непустых пунктов по 300 символов')
      if (
        n.requireChecklist !== undefined &&
        (typeof n.requireChecklist !== 'boolean' || (n.requireChecklist && !n.checklist?.length))
      )
        throw Error('Добавьте пункты обязательного чек-листа')
    }
    if (n.kind === 'delay' && (!Number.isInteger(n.minutes) || n.minutes! < 1 || n.minutes! > 43200))
      throw Error('Задержка от 1 до 43 200 минут')
    if (
      n.kind === 'result' &&
      (!Number.isInteger(n.timeoutMinutes) ||
        n.timeoutMinutes! < 1 ||
        n.timeoutMinutes! > 43200 ||
        !['approved', 'submitted'].includes(n.condition!))
    )
      throw Error('Выберите условие и срок ожидания до 30 дней')
    ids.add(n.id)
  }
  for (const e of g.edges) {
    if (
      !e ||
      typeof e.id !== 'string' ||
      !e.id ||
      e.id in Object.prototype ||
      edgeIds.has(e.id) ||
      !ids.has(e.source) ||
      !ids.has(e.target) ||
      e.source === e.target
    )
      throw Error('Некорректная связь')
    edgeIds.add(e.id)
  }
  const starts = g.nodes.filter((n) => n.kind === 'start')
  if (starts.length !== 1 || !g.nodes.some((n) => n.kind === 'end'))
    throw Error('Нужны один старт и завершение')
  for (const n of g.nodes) {
    const out = g.edges.filter((e) => e.source === n.id)
    if (n.kind === 'start' && g.edges.some((e) => e.target === n.id)) throw Error('Старт не имеет входов')
    if (n.kind === 'result') {
      const input = g.edges.filter((e) => e.target === n.id)
      const delay = g.nodes.find((d) => d.id === input[0]?.source && d.kind === 'delay')
      const task = g.nodes.find((t) => t.id === n.taskId && t.kind === 'task')
      const incoming = g.edges.filter((e) => e.target === delay?.id)
      if (
        !task ||
        !delay ||
        input.length !== 1 ||
        incoming.length !== 2 ||
        !incoming.some((e) => e.source === task.id) ||
        !out.some((e) => e.branch === 'no' && e.target === delay.id) ||
        delay.minutes! > n.timeoutMinutes!
      )
        throw Error(
          'Свяжите выбранное поручение с задержкой, затем с проверкой. Выход «Нет» верните к этой задержке. Проверьте срок ожидания.',
        )
    }
    if (n.kind === 'decision' || n.kind === 'result') {
      if (out.length !== 2 || !out.some((e) => e.branch === 'yes') || !out.some((e) => e.branch === 'no'))
        throw Error('Решение требует выходы Да и Нет')
    } else if (n.kind === 'fork') {
      if (out.length < 2 || out.some((e) => e.branch !== undefined))
        throw Error('Разветвление требует минимум два выхода')
    } else if (out.length !== (n.kind === 'end' ? 0 : 1) || out.some((e) => e.branch !== undefined))
      throw Error('Некорректное число выходов')
  }
  const visited = new Set<string>(),
    active = new Set<string>()
  function visit(id: string) {
    if (active.has(id)) throw Error('Возврат разрешён только из проверки результата к задержке')
    if (visited.has(id)) return
    active.add(id)
    for (const e of g.edges.filter((e) => e.source === id)) {
      if (e.branch === 'no' && g.nodes.some((n) => n.id === id && n.kind === 'result')) continue
      visit(e.target)
    }
    active.delete(id)
    visited.add(id)
  }
  visit(starts[0].id)
  if (visited.size !== ids.size) throw Error('Есть недостижимые блоки')
  return {
    nodes: g.nodes.map((n) => ({
      id: n.id,
      kind: n.kind,
      title: n.title.trim(),
      x: n.x,
      y: n.y,
      ...(n.kind === 'task'
        ? {
            functionId: n.functionId,
            hours: n.hours,
            ...(n.recipient ? { recipient: n.recipient } : {}),
            ...(n.recipientUserId ? { recipientUserId: n.recipientUserId } : {}),
            ...(n.reviewerUserId ? { reviewerUserId: n.reviewerUserId } : {}),
            ...(n.description !== undefined ? { description: n.description } : {}),
            ...(n.checklist !== undefined ? { checklist: [...n.checklist] } : {}),
            ...(n.requireChecklist !== undefined ? { requireChecklist: n.requireChecklist } : {}),
          }
        : {}),
      ...(n.kind === 'delay' ? { minutes: n.minutes } : {}),
      ...(n.kind === 'result'
        ? { taskId: n.taskId, condition: n.condition, timeoutMinutes: n.timeoutMinutes }
        : {}),
    })),
    edges: g.edges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      ...(e.branch ? { branch: e.branch } : {}),
    })),
  }
}
export function previewGraph(raw: unknown, choices: Record<string, 'yes' | 'no'> = {}) {
  const g = validateGraph(raw)
  if (g.nodes.some((n) => n.kind === 'fork' || n.kind === 'join' || n.kind === 'delay')) {
    let state = initialize(g)
    while (true) {
      const next = g.nodes.find(
        (n) =>
          state.nodes[n.id] === 'active' &&
          (n.kind === 'task' ||
            n.kind === 'delay' ||
            n.kind === 'result' ||
            (n.kind === 'decision' && choices[n.id])),
      )
      if (!next) break
      state = completeNode(
        g,
        state,
        next.id,
        next.kind === 'decision' ? choices[next.id] : next.kind === 'result' ? 'yes' : undefined,
      )
    }
    const path = g.nodes.filter((n) => state.nodes[n.id] === 'done')
    const decision = g.nodes.find((n) => state.nodes[n.id] === 'active' && n.kind === 'decision')
    if (decision) path.push(decision)
    return { path, complete: isComplete(state), state }
  }
  let current = g.nodes.find((n) => n.kind === 'start')!
  const path: GraphNode[] = []
  while (true) {
    path.push(current)
    if (current.kind === 'end') return { path, complete: true }
    const choice = choices[current.id]
    if (current.kind === 'decision' && !choice) return { path, complete: false }
    const edge = g.edges.find(
      (e) => e.source === current.id && (current.kind !== 'decision' || e.branch === choice),
    )
    if (!edge) throw Error('Некорректный вариант решения')
    current = g.nodes.find((n) => n.id === edge.target)!
  }
}
