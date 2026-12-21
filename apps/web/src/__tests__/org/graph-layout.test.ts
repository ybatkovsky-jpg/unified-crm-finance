import { expect, it } from 'vitest'
import { arrangeGraph, copyGraph } from '@/lib/org/graph-layout'
import type { GraphNode, ProcessGraph } from '@/lib/org/process-graph'

function graph(kinds: GraphNode['kind'][], pairs: [number, number, ('yes' | 'no')?][]): ProcessGraph {
  return {
    nodes: kinds.map((kind, i) => ({ id: String(i), kind, title: kind, x: 5, y: 7 })),
    edges: pairs.map(([source, target, branch], i) => ({
      id: String(i),
      source: String(source),
      target: String(target),
      branch,
    })),
  }
}

it('выравнивает возврат через задержку, не меняя связи или исходную версию', () => {
  const original = graph(
    ['start', 'task', 'delay', 'result', 'end'],
    [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 2, 'no'],
      [3, 4, 'yes'],
    ],
  )
  const arranged = arrangeGraph(original)
  expect(arranged.edges).toEqual(original.edges)
  expect(arranged.nodes.map((n) => n.x)).toEqual([0, 288, 576, 864, 1152])
  expect(original.nodes.every((n) => n.x === 5 && n.y === 7)).toBe(true)
  expect(arrangeGraph(arranged)).toEqual(arranged)
})

it('разводит параллельные поручения и размещает объединение после длинной ветки', () => {
  const g = graph(
    ['start', 'fork', 'task', 'task', 'task', 'join', 'end', 'task'],
    [
      [0, 1],
      [1, 2],
      [1, 3],
      [3, 4],
      [4, 5],
      [2, 5],
      [5, 6],
    ],
  )
  const { nodes } = arrangeGraph(g)
  expect(nodes[2].x).toBe(nodes[3].x)
  expect(nodes[2].y).not.toBe(nodes[3].y)
  expect(nodes[5].x).toBeGreaterThan(nodes[4].x)
  expect(new Set(nodes.map((n) => [n.x, n.y].join(','))).size).toBe(nodes.length)
})

it('не зацикливается при ошибке в незавершённой схеме', () => {
  expect(() =>
    arrangeGraph(
      graph(
        ['task', 'task'],
        [
          [0, 1],
          [1, 0],
        ],
      ),
    ),
  ).toThrow('цикл')
})

it('отделяет копию от оригинала даже при предельной длине названия', () => {
  const original = graph(['start', 'end'], [[0, 1]])
  const copy = copyGraph('Я'.repeat(200), original)
  copy.graph.nodes[0].title = 'Изменено'
  copy.graph.edges.length = 0
  expect(copy.title).toHaveLength(200)
  expect(copy.title.endsWith('копия')).toBe(true)
  expect(original.nodes[0].title).toBe('start')
  expect(original.edges).toHaveLength(1)
  expect(Object.keys(copy).sort()).toEqual(['graph', 'title'])
})
