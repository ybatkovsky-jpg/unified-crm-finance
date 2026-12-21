import { graphParticipants } from '@/lib/org/graph-participants'
import { expect, it } from 'vitest'
import { validateGraph, previewGraph, type ProcessGraph } from '@/lib/org/process-graph'
const graph: ProcessGraph = {
  nodes: [
    { id: 's', kind: 'start', title: 'Старт', x: 0, y: 0 },
    { id: 'd', kind: 'decision', title: 'Готово?', x: 0, y: 1 },
    { id: 't', kind: 'task', title: 'Исправить', x: 0, y: 2, functionId: 'mount', hours: 24 },
    { id: 'e', kind: 'end', title: 'Конец', x: 0, y: 3 },
  ],
  edges: [
    { id: '1', source: 's', target: 'd' },
    { id: '2', source: 'd', target: 'e', branch: 'yes' },
    { id: '3', source: 'd', target: 't', branch: 'no' },
    { id: '4', source: 't', target: 'e' },
  ],
}
it('сохраняет выбор по имени и проверяет роли', () => {
  const task = { ...graph.nodes[2], recipientUserId: 'second', reviewerUserId: 'head2' }
  const withTask = (fields: object) => ({
    ...graph,
    nodes: graph.nodes.map((n) => (n.kind === 'task' ? { ...task, ...fields } : n)),
  })
  expect(validateGraph(withTask({})).nodes[2]).toEqual(task)
  for (const invalid of [
    { recipientUserId: 3 },
    { recipientUserId: '' },
    { reviewerUserId: 'second' },
    { recipient: 'head' },
  ])
    expect(() => validateGraph(withTask(invalid))).toThrow()
  const members = [
    { role: 'responsible', userId: 'first' },
    { role: 'responsible', userId: 'second' },
    { role: 'head', userId: 'head1' },
    { role: 'head', userId: 'head2', substituteId: 'second' },
  ]
  expect(graphParticipants(task, members).reviewerId).toBeUndefined()
  expect(graphParticipants({ ...task, recipientUserId: 'first' }, members)).toMatchObject({
    assigneeId: 'first',
    reviewerId: 'second',
  })
  expect(graphParticipants(graph.nodes[2], members)).toMatchObject({
    assigneeId: 'first',
    reviewerId: 'head1',
  })
})
it('validates connected graph', () => expect(validateGraph(graph)).toEqual(graph))
it('проверяет описание и перечень действий перед публикацией', () => {
  const withTask = (fields: object) => ({
    ...graph,
    nodes: graph.nodes.map((n) => (n.kind === 'task' ? { ...n, ...fields } : n)),
  })
  const valid = withTask({
    description: 'Проверьте замеры',
    checklist: ['Длина', 'Ширина'],
    requireChecklist: true,
  })
  expect(validateGraph(valid)).toEqual(valid)
  for (const fields of [
    { description: 4 },
    { description: 'я'.repeat(4001) },
    { checklist: 'a' },
    { checklist: [false] },
    { checklist: ['  '] },
    { checklist: ['б'.repeat(301)] },
    { checklist: Array(51).fill('а') },
    { requireChecklist: true },
    { requireChecklist: 1 },
  ])
    expect(() => validateGraph(withTask(fields))).toThrow()
})
it('pauses at decision', () =>
  expect(previewGraph(graph)).toMatchObject({ complete: false, path: [graph.nodes[0], graph.nodes[1]] }))
it('previews yes', () =>
  expect(previewGraph(graph, { d: 'yes' }).path.map((n) => n.id)).toEqual(['s', 'd', 'e']))
it('previews no', () =>
  expect(previewGraph(graph, { d: 'no' }).path.map((n) => n.id)).toEqual(['s', 'd', 't', 'e']))
it('rejects missing decision exit', () =>
  expect(() => validateGraph({ ...graph, edges: graph.edges.filter((e) => e.id !== '3') })).toThrow())
it('rejects cycle', () =>
  expect(() =>
    validateGraph({ ...graph, edges: graph.edges.map((e) => (e.id === '4' ? { ...e, target: 'd' } : e)) }),
  ).toThrow())
it('rejects unreachable block', () =>
  expect(() =>
    validateGraph({
      ...graph,
      nodes: [...graph.nodes, { id: 'extra', kind: 'end', title: 'Extra', x: 0, y: 0 }],
    }),
  ).toThrow())
it('rejects missing function', () =>
  expect(() =>
    validateGraph({ ...graph, nodes: graph.nodes.map((n) => (n.id === 't' ? { ...n, functionId: '' } : n)) }),
  ).toThrow())
it('rejects duplicate node', () =>
  expect(() => validateGraph({ ...graph, nodes: [...graph.nodes, graph.nodes[0]] })).toThrow())

const waitGraph = {
  nodes: ['start', 'task', 'delay', 'result', 'end'].map((kind, i) => ({
    id: String(i),
    kind,
    title: kind,
    x: 0,
    y: i,
    ...(i === 1
      ? { functionId: 'f', hours: 1, recipient: 'head' }
      : i === 2
        ? { minutes: 1 }
        : i === 3
          ? { taskId: '1', timeoutMinutes: 10, condition: 'approved' }
          : {}),
  })),
  edges: [
    [0, 1],
    [1, 2],
    [2, 3],
    [3, 4],
    [3, 2],
  ].map(([from, to], i) => ({
    id: String(i),
    source: String(from),
    target: String(to),
    ...(i === 3 ? { branch: 'yes' } : i === 4 ? { branch: 'no' } : {}),
  })),
}
it('предпросмотр проверки не зацикливается', () => {
  expect(previewGraph(waitGraph).complete).toBe(true)
  expect(validateGraph(waitGraph).nodes[1].recipient).toBe('head')
})
it('требует положительную задержку, ссылку на поручение и разрешённую роль', () => {
  for (const [index, patch] of [
    [2, { minutes: 0 }],
    [3, { taskId: 'missing' }],
    [3, { timeoutMinutes: 0 }],
    [1, { recipient: 'other' }],
  ] as const) {
    expect(() =>
      validateGraph({
        ...waitGraph,
        nodes: waitGraph.nodes.map((n, i) => (i === index ? { ...n, ...patch } : n)),
      }),
    ).toThrow()
  }
})
it('не разрешает повторно создавать задачу вместо ожидания', () => {
  expect(() =>
    validateGraph({
      ...waitGraph,
      edges: waitGraph.edges.map((e) => (e.branch === 'no' ? { ...e, target: '1' } : e)),
    }),
  ).toThrow()
})
