'use client'
import { useEffect, useState } from 'react'
import {
  Position,
  ReactFlow,
  Background,
  Controls,
  applyNodeChanges,
  applyEdgeChanges,
  type Node,
  type Edge,
  type Connection,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import type { ProcessGraph, GraphNode } from '@/lib/org/process-graph'
import { arrangeGraph, copyGraph } from '@/lib/org/graph-layout'
import { processEdge, processEdgeTypes } from '@/components/org/polling-edge'
import { GraphPeople } from '@/components/org/graph-people'
import type { GraphFunction } from '@/lib/org/graph-participants'
import Link from 'next/link'
type Draft = {
  pausedAt: string | null
  updatedAt: string
  id: string
  title: string
  graph: ProcessGraph
  versions: { id: string; number: number; graph: ProcessGraph }[]
}
function graphKey(g?: ProcessGraph) {
  return JSON.stringify(g, (_key, value) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)))
      : value,
  )
}
const labels = {
  start: 'Старт',
  task: 'Поручение',
  delay: 'Задержка',
  result: 'Проверка результата',
  decision: 'Решение',
  end: 'Завершение',
  fork: 'Параллельный старт',
  join: 'Объединение',
}
export default function GraphPage() {
  const [graph, setGraph] = useState<ProcessGraph>({ nodes: [], edges: [] })
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [functions, setFunctions] = useState<GraphFunction[]>([])
  const [id, setId] = useState(''),
    [title, setTitle] = useState(''),
    [selected, setSelected] = useState(''),
    [branch, setBranch] = useState<'yes' | 'no'>('yes'),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  const [choices, setChoices] = useState<Record<string, 'yes' | 'no'>>({})
  const [preview, setPreview] = useState<{ path: GraphNode[]; complete: boolean }>()
  const [version, setVersion] = useState('')
  const [message, notify] = useState('')
  const [edgeId, selectEdge] = useState('')
  const [layout, refit] = useState(0)
  const [previous, remember] = useState<GraphNode[]>()
  function arrange() {
    try {
      const next = arrangeGraph(graph)
      remember(graph.nodes)
      setGraph(next)
      refit((n) => n + 1)
      setError('')
      notify('Блоки выровнены. Сохраните черновик, чтобы запомнить расположение.')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Не удалось выровнять блоки')
    }
  }
  function duplicate(name: string, source: ProcessGraph) {
    const copy = copyGraph(name, source)
    setId('')
    setVersion('')
    setSelected('')
    selectEdge('')
    setTitle(copy.title)
    setGraph(copy.graph)
    setPreview(undefined)
    setChoices({})
    remember(undefined)
    setError('')
    notify(
      'Открыта копия. Настройки запуска и история останутся в исходном процессе. Сохраните новый черновик.',
    )
  }
  async function load(initial = false) {
    const r = await fetch('/api/org/process-graphs')
    if (!r.ok) throw Error('Доступ недоступен')
    const d = await r.json()
    setDrafts(d.drafts)
    setFunctions(d.functions)
    if (initial) {
      const query = new URLSearchParams(location.search)
      if (query.has('duplicate')) {
        const source = d.drafts.find((v: Draft) => v.id === query.get('duplicate'))
        if (!source) throw Error('Исходная схема не найдена')
        duplicate(source.title, source.graph)
        return
      }
      const draft = d.drafts.find((v: Draft) => v.id === query.get('id'))
      if (draft) {
        setId(draft.id)
        setTitle(draft.title)
        setGraph(draft.graph)
      }
      if (query.has('copy')) {
        const source = await fetch('/api/org/processes')
        if (!source.ok) throw Error('Шаблон недоступен')
        const t = (await source.json()).templates.find((v: Draft) => v.id === query.get('copy'))
        if (!t?.versions[0]) throw Error('Версия шаблона не найдена')
        const steps = t.versions[0].definition as { title: string; hours: number; functionId: string }[]
        const nodes: GraphNode[] = [
          { id: 'start', kind: 'start', title: 'Старт', x: 0, y: 0 },
          ...steps.map((step, i) => ({
            title: step.title,
            hours: step.hours,
            functionId: step.functionId,
            id: 'task' + i,
            kind: 'task' as const,
            x: 0,
            y: 130 * (i + 1),
          })),
          { id: 'end', kind: 'end', title: 'Завершение', x: 0, y: 130 * (steps.length + 1) },
        ]
        setTitle(t.title)
        setGraph({
          nodes,
          edges: nodes.slice(1).map((n, i) => ({ id: 'edge' + i, source: nodes[i].id, target: n.id })),
        })
        notify('Проверьте порядок поручений и сохраните копию. Исходная версия останется без изменений.')
      }
    }
  }
  useEffect(() => {
    void load(true).catch((e) => setError(e.message))
  }, [])
  const nodes: Node[] = graph.nodes.map((n) => ({
    id: n.id,
    style: {
      borderRadius: 14,
      border: '2px solid ' + (selected === n.id ? 'var(--primary)' : 'var(--border)'),
      borderLeft:
        '5px solid ' +
        {
          start: '#348568',
          end: '#348568',
          task: '#5680a6',
          result: '#bc8537',
          decision: '#bc8537',
          delay: '#9167ac',
          fork: '#438a89',
          join: '#438a89',
        }[n.kind],
      background: 'var(--card)',
      color: 'var(--card-foreground)',
      textAlign: 'left',
      boxShadow: '0 3px 8px #0000000c',
    },
    width: 194,
    height: 88,
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    position: { x: n.x, y: n.y },
    data: {
      label: (
        <div className="space-y-1 break-words">
          <strong className="line-clamp-2">{n.title}</strong>
          <div className="line-clamp-2 text-xs">
            {n.kind === 'delay'
              ? n.minutes + ' мин'
              : n.kind === 'task'
                ? (functions.find((f) => f.id === n.functionId)?.name ?? 'Выберите функцию') +
                  ' · ' +
                  (n.recipientUserId
                    ? (functions
                        .find((f) => f.id === n.functionId)
                        ?.members.find(
                          (m) => m.userId === n.recipientUserId && m.role === (n.recipient ?? 'responsible'),
                        )?.name ?? 'Сотрудник недоступен')
                    : n.recipient === 'head'
                      ? 'Руководитель'
                      : 'Исполнитель')
                : labels[n.kind]}
          </div>
        </div>
      ),
    },
    selected: n.id === selected,
  }))
  const edges: Edge[] = graph.edges.map((e) => ({
    ...processEdge(graph, e),
    selected: e.id === edgeId,
  }))
  const node = graph.nodes.find((n) => n.id === selected)
  function edit(p: Partial<GraphNode>) {
    setGraph((g) => ({ ...g, nodes: g.nodes.map((n) => (n.id === selected ? { ...n, ...p } : n)) }))
    setPreview(undefined)
  }
  function connect(c: Pick<Connection, 'source' | 'target'>) {
    if (!c.source || !c.target || c.source === c.target) return
    const source = graph.nodes.find((n) => n.id === c.source)
    const branching = source?.kind === 'decision' || source?.kind === 'result'
    if (source?.kind === 'end' || graph.nodes.find((n) => n.id === c.target)?.kind === 'start') {
      setError('Старт не имеет входов, завершение не имеет выходов')
      return
    }
    if (
      graph.edges.some(
        (e) =>
          e.source === c.source &&
          (branching ? e.branch === branch : source?.kind !== 'fork' || e.target === c.target),
      )
    ) {
      setError('Этот выход уже занят. Выберите другой выход или удалите текущую связь.')
      return
    }
    setError('')
    setGraph((g) => ({
      ...g,
      edges: [
        ...g.edges,
        {
          id: crypto.randomUUID(),
          source: c.source,
          target: c.target,
          ...(g.nodes.some((n) => n.id === c.source && (n.kind === 'decision' || n.kind === 'result'))
            ? { branch }
            : {}),
        },
      ],
    }))
    setPreview(undefined)
  }
  async function send(action: string, answers = choices) {
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/org/process-graphs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          id: id || undefined,
          title,
          graph,
          choices: answers,
          expectedUpdatedAt: drafts.find((d) => d.id === id)?.updatedAt,
        }),
      })
      const d = await r.json()
      if (!r.ok) throw Error(d.message || d.error)
      if (action === 'preview') setPreview(d)
      else {
        if (action === 'save') {
          setId(d.id)
          window.history.replaceState(null, '', '/org/processes/graph?id=' + encodeURIComponent(d.id))
        }
        notify(action === 'save' ? 'Черновик сохранён' : 'Опубликована версия ' + d.number)
        await load()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    } finally {
      setBusy(false)
    }
  }
  const draft = drafts.find((d) => d.id === id)
  function replacingDraft() {
    if (version || (!id && !title && !graph.nodes.length)) return true
    if (draft && draft.title === title && graphKey(draft.graph) === graphKey(graph)) return true
    return confirm('Сменить схему и потерять несохранённые изменения?')
  }
  function add(kind: GraphNode['kind']) {
    const key = crypto.randomUUID()
    const item: GraphNode = {
      id: key,
      kind,
      title: labels[kind],
      x: 60 + (graph.nodes.length % 4) * 230,
      y: 70 + Math.floor(graph.nodes.length / 4) * 155,
      ...(kind === 'task'
        ? { hours: 24, functionId: '', recipient: 'responsible' }
        : kind === 'delay'
          ? { minutes: 1 }
          : kind === 'result'
            ? { taskId: '', condition: 'approved', timeoutMinutes: 1440 }
            : {}),
    }
    setGraph((g) => ({ ...g, nodes: [...g.nodes, item] }))
    setSelected(key)
    setPreview(undefined)
  }
  return (
    <main className="space-y-4 p-4 [&_input]:rounded-lg [&_input]:border [&_input]:p-2 [&_select]:rounded-lg [&_select]:border [&_select]:bg-background [&_select]:p-2 [&_label]:grid [&_label]:gap-1 [&_label]:text-sm">
      <nav className="flex flex-wrap gap-4 text-sm text-primary">
        <Link href="/org/processes">← Бизнес-процессы</Link>
        {draft?.versions[0] && (
          <>
            {draft.pausedAt ? (
              <span>Новые запуски на паузе</span>
            ) : (
              <Link href={'/org/processes/runs?version=' + draft.versions[0].id}>Запустить</Link>
            )}
            <Link href={'/org/processes/runs?draft=' + id}>История</Link>
            <Link href={'/org/processes/triggers?version=' + draft.versions[0].id}>Условия старта</Link>
          </>
        )}
      </nav>
      <h1 className="text-xl font-semibold">Конструктор процесса</h1>
      {message && <p role="status">{message}</p>}
      <p className="text-sm text-muted-foreground">
        Добавьте блоки и соедините правую точку одного блока с левой точкой следующего. Для развилки выберите
        выход перед соединением.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Черновик"
          value={id}
          onChange={(e) => {
            if (!replacingDraft()) return
            notify('')
            const d = drafts.find((d) => d.id === e.target.value)
            remember(undefined)
            selectEdge('')
            setChoices({})
            setId(e.target.value)
            setVersion('')
            setPreview(undefined)
            setSelected('')
            if (d) {
              setTitle(d.title)
              setGraph(d.graph)
            } else {
              setTitle('')
              setGraph({ nodes: [], edges: [] })
            }
          }}
        >
          <option value="">Новый черновик</option>
          {drafts.map((d) => (
            <option key={d.id} value={d.id}>
              {d.title}
            </option>
          ))}
        </select>
        <input
          placeholder="Название процесса"
          disabled={!!version}
          aria-label="Название"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
        />
        <select
          aria-label="Версия для просмотра"
          value={version}
          onChange={(e) => {
            if (!replacingDraft()) return
            notify('')
            setSelected('')
            setVersion(e.target.value)
            const v = draft?.versions.find((v) => v.id === e.target.value)
            remember(undefined)
            selectEdge('')
            setChoices({})
            if (v) setGraph(v.graph)
            else if (draft) setGraph(draft.graph)
            setPreview(undefined)
          }}
        >
          <option value="">Черновик</option>
          {draft?.versions.map((v) => (
            <option key={v.id} value={v.id}>
              Версия {v.number}
            </option>
          ))}
        </select>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <button
          className="rounded-lg border bg-card px-3 py-2 text-sm disabled:opacity-50"
          disabled={busy || !!version || graph.nodes.length < 2}
          onClick={arrange}
        >
          Привести в порядок
        </button>
        {previous && (
          <button
            className="rounded-lg border px-3 py-2 text-sm"
            disabled={busy}
            onClick={() => {
              setGraph((g) => ({
                ...g,
                nodes: g.nodes.map((n) => {
                  const old = previous.find((p) => p.id === n.id)
                  return old ? { ...n, x: old.x, y: old.y } : n
                }),
              }))
              remember(undefined)
              refit((n) => n + 1)
              notify('Возвращено прежнее расположение блоков.')
            }}
          >
            Отменить выравнивание
          </button>
        )}
        {id && (
          <button
            className="rounded-lg border bg-card px-3 py-2 text-sm"
            disabled={busy}
            onClick={() => duplicate(title, graph)}
          >
            Создать копию
          </button>
        )}
        {(Object.keys(labels) as GraphNode['kind'][]).map((kind) => (
          <button
            className="rounded-lg border bg-card px-3 py-2 text-sm hover:bg-muted"
            key={kind}
            disabled={!!version}
            onClick={() => add(kind)}
          >
            + {labels[kind]}
          </button>
        ))}
        <label>
          Выход для соединения{' '}
          <select value={branch} onChange={(e) => setBranch(e.target.value as 'yes' | 'no')}>
            <option value="yes">Да</option>
            <option value="no">Нет</option>
          </select>
        </label>
      </div>
      <div className="relative h-[480px] overflow-hidden rounded-xl border bg-muted/40">
        {!graph.nodes.length && (
          <p className="pointer-events-none absolute inset-0 z-10 grid place-items-center text-center text-sm text-muted-foreground">
            Начните с блока «Старт»
          </p>
        )}
        <ReactFlow
          key={[layout, id, version, ...graph.nodes.map((n) => n.id)].join('|')}
          edgeTypes={processEdgeTypes}
          minZoom={0.04}
          fitViewOptions={{ maxZoom: 1, padding: 0.12 }}
          nodes={nodes}
          edges={edges}
          fitView
          nodesDraggable={!version}
          nodesConnectable={!version}
          onNodeClick={(_, n) => {
            setSelected(n.id)
            selectEdge('')
          }}
          onEdgeClick={(_, e) => {
            selectEdge(e.id)
            setSelected('')
          }}
          onConnect={version ? undefined : connect}
          onNodesChange={(changes) => {
            if (version || !changes.some((c) => c.type === 'position' || c.type === 'remove')) return
            const next = applyNodeChanges(changes, nodes)
            setGraph((g) => ({
              ...g,
              nodes: g.nodes
                .filter((n) => next.some((v) => v.id === n.id))
                .map((n) => {
                  const v = next.find((v) => v.id === n.id)!
                  return { ...n, x: v.position.x, y: v.position.y }
                }),
              edges: g.edges.filter(
                (e) => next.some((n) => n.id === e.source) && next.some((n) => n.id === e.target),
              ),
            }))
          }}
          onEdgesChange={(changes) => {
            if (version || !changes.some((c) => c.type === 'remove')) return
            const next = applyEdgeChanges(changes, edges)
            setGraph((g) => ({ ...g, edges: g.edges.filter((e) => next.some((v) => v.id === e.id)) }))
          }}
        >
          <Background />
          <Controls />
        </ReactFlow>
      </div>
      {edgeId && !version && (
        <button
          className="text-destructive"
          onClick={() => {
            setGraph({ ...graph, edges: graph.edges.filter((e) => e.id !== edgeId) })
            selectEdge('')
          }}
        >
          Удалить связь
        </button>
      )}
      {node && !version && (
        <section className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-4">
          <label>
            Название блока
            <input value={node.title} onChange={(e) => edit({ title: e.target.value })} />
          </label>
          {node.kind === 'task' && (
            <>
              <label>
                Функция
                <select
                  value={node.functionId}
                  onChange={(e) =>
                    edit({
                      functionId: e.target.value,
                      recipientUserId: undefined,
                      reviewerUserId: undefined,
                    })
                  }
                >
                  <option value="">Выберите функцию</option>
                  {functions.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Получатель
                <select
                  value={node.recipient ?? 'responsible'}
                  onChange={(e) =>
                    edit({
                      recipient: e.target.value as GraphNode['recipient'],
                      recipientUserId: undefined,
                      reviewerUserId: undefined,
                    })
                  }
                >
                  <option value="responsible">Исполнитель функции</option>
                  <option value="head">Руководитель функции</option>
                </select>
              </label>
              <label>
                Срок, часы
                <input
                  type="number"
                  min={1}
                  max={720}
                  value={node.hours}
                  onChange={(e) => edit({ hours: Number(e.target.value) })}
                />
              </label>
              {node.functionId && (
                <GraphPeople
                  node={node}
                  members={functions.find((f) => f.id === node.functionId)?.members ?? []}
                  edit={edit}
                />
              )}
              <div className="grid w-full gap-3 md:grid-cols-2">
                <label>
                  Описание поручения
                  <textarea
                    className="rounded-lg border bg-background p-2"
                    rows={4}
                    maxLength={4000}
                    placeholder="Что нужно сделать и какой результат передать"
                    value={typeof node.description === 'string' ? node.description : ''}
                    onChange={(e) => edit({ description: e.target.value })}
                  />
                </label>
                <label>
                  Чек-лист · один пункт на строку
                  <textarea
                    className="rounded-lg border bg-background p-2"
                    rows={4}
                    maxLength={15049}
                    placeholder="До 50 пунктов по 300 символов"
                    value={Array.isArray(node.checklist) ? node.checklist.join('\n') : ''}
                    onChange={(e) => {
                      const checklist = e.target.value ? e.target.value.split('\n') : []
                      edit({ checklist, ...(!checklist.length ? { requireChecklist: false } : {}) })
                    }}
                    onBlur={(e) => {
                      const checklist = e.target.value
                        .split('\n')
                        .map((s) => s.trim())
                        .filter(Boolean)
                      if (checklist.join('\n') !== e.target.value)
                        edit({ checklist, ...(!checklist.length ? { requireChecklist: false } : {}) })
                    }}
                  />
                </label>
              </div>
              {!!node.checklist?.length && (
                <label className="!flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={node.requireChecklist === true}
                    onChange={(e) => edit({ requireChecklist: e.target.checked })}
                  />
                  Требовать все отметки перед сдачей
                </label>
              )}
            </>
          )}
          {node.kind === 'delay' && (
            <label>
              Задержка, минуты
              <input
                type="number"
                min={1}
                max={43200}
                value={node.minutes}
                onChange={(e) => edit({ minutes: Number(e.target.value) })}
              />
            </label>
          )}
          {node.kind === 'result' && (
            <>
              <label>
                Проверять поручение
                <select value={node.taskId} onChange={(e) => edit({ taskId: e.target.value })}>
                  <option value="">Выберите поручение</option>
                  {graph.nodes
                    .filter((n) => n.kind === 'task')
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.title}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Результат
                <select
                  value={node.condition}
                  onChange={(e) => edit({ condition: e.target.value as GraphNode['condition'] })}
                >
                  <option value="approved">Согласован</option>
                  <option value="submitted">Передан на согласование</option>
                </select>
              </label>
              <label>
                Предел ожидания, минуты
                <input
                  type="number"
                  min={1}
                  max={43200}
                  value={node.timeoutMinutes}
                  onChange={(e) => edit({ timeoutMinutes: Number(e.target.value) })}
                />
              </label>
              <p className="basis-full text-sm">
                Соедините поручение с задержкой, затем с этой проверкой. Верните «Нет» к задержке. При
                истечении срока запуск приостановится.
              </p>
            </>
          )}
          {node.kind !== 'end' && (
            <div className="flex basis-full flex-wrap items-end gap-3 border-t pt-3">
              {(node.kind === 'decision' || node.kind === 'result') && (
                <label>
                  Ветка
                  <select value={branch} onChange={(e) => setBranch(e.target.value as 'yes' | 'no')}>
                    <option value="yes">Да</option>
                    <option value="no">Нет</option>
                  </select>
                </label>
              )}
              <label>
                Соединить с блоком
                <select value="" onChange={(e) => connect({ source: node.id, target: e.target.value })}>
                  <option value="">Выберите следующий блок</option>
                  {graph.nodes
                    .filter((n) => n.id !== node.id && n.kind !== 'start')
                    .map((n) => (
                      <option key={n.id} value={n.id}>
                        {n.title}
                      </option>
                    ))}
                </select>
              </label>
              {graph.edges
                .filter((e) => e.source === node.id)
                .map((e) => (
                  <button
                    key={e.id}
                    className="rounded-lg border p-2 text-sm"
                    onClick={() => setGraph({ ...graph, edges: graph.edges.filter((x) => x.id !== e.id) })}
                  >
                    {e.branch === 'yes' ? 'Да' : e.branch === 'no' ? 'Нет' : ''} →{' '}
                    {graph.nodes.find((n) => n.id === e.target)?.title} ×
                  </button>
                ))}
            </div>
          )}
          <button
            className="text-sm text-destructive"
            onClick={() => {
              setGraph({
                nodes: graph.nodes.filter((n) => n.id !== node.id),
                edges: graph.edges.filter((e) => e.source !== node.id && e.target !== node.id),
              })
              setSelected('')
            }}
          >
            Удалить блок
          </button>
        </section>
      )}
      <div className="flex flex-wrap gap-3 [&_button]:rounded-lg [&_button]:border [&_button]:bg-card [&_button]:p-2 [&_button:disabled]:opacity-50">
        <button disabled={busy || !!version || !title.trim()} onClick={() => void send('save')}>
          Сохранить черновик
        </button>
        <button
          disabled={
            busy || !id || !!version || draft?.title !== title || graphKey(draft?.graph) !== graphKey(graph)
          }
          onClick={() => void send('publish')}
        >
          Опубликовать сохранённый черновик
        </button>
        <button
          disabled={busy}
          onClick={() => {
            setChoices({})
            void send('preview', {})
          }}
        >
          Тестовый предпросмотр
        </button>
      </div>
      {preview && (
        <section>
          <h2>Предпросмотр без заданий</h2>
          <p>Ожидания пропускаются, результат считается согласованным.</p>
          {preview.path.map((n) => (
            <p key={n.id}>{n.title}</p>
          ))}
          {preview.complete ? (
            <p>Завершено</p>
          ) : (
            (['yes', 'no'] as const).map((choice) => (
              <button
                key={choice}
                onClick={() => {
                  const next = { ...choices, [preview.path.at(-1)!.id]: choice }
                  setChoices(next)
                  void send('preview', next)
                }}
              >
                {choice === 'yes' ? 'Да' : 'Нет'}
              </button>
            ))
          )}
        </section>
      )}
    </main>
  )
}
