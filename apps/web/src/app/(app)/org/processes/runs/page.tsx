'use client'
import { useEffect, useState } from 'react'
import { ReactFlow, Background, Controls, Position } from '@xyflow/react'
import { processEdge, processEdgeTypes } from '@/components/org/polling-edge'
import '@xyflow/react/dist/style.css'
import type { ProcessGraph } from '@/lib/org/process-graph'
import type { RuntimeState } from '@/lib/org/process-graph-runtime'
import { lastReturn, runHistory, type RunEvent } from '@/lib/org/run-history'
import Link from 'next/link'
type Run = {
  wakeAt: string | null
  journal: RunEvent[]
  createdAt: string
  id: string
  status: string
  reason: string | null
  startedBy: string
  state: RuntimeState
  version: { title: string; number: number; graph: ProcessGraph }
  work: {
    journal: RunEvent[]
    nodeId: string
    status: string
    assignee: { name: string }
    reviewer: { name: string }
    assigneeId: string
    reviewerId: string
    taskId: string | null
    task: { checkedItems: number[] } | null
    dueDate: string
  }[]
}
function statusLabel(value: string) {
  const labels: Record<string, string> = {
    active: 'В работе',
    working: 'В работе',
    stopped: 'Остановлен',
    blocked: 'Заблокирован',
    done: 'Завершено',
    skipped: 'Пропущено',
    pending: 'Ожидание',
    returned: 'Возвращено',
    review: 'На согласовании',
    wait: 'Ожидание',
    check: 'Проверка результата',
    assign: 'Назначение',
    decide: 'Решение',
    stop: 'Остановка',
    elapsed: 'Задержка завершена',
    checkItem: 'Чек-лист',
    submit: 'Передано на согласование',
    approve: 'Согласовано',
    return: 'Возврат на доработку',
    overdue: 'Срок поручения истёк',
  }
  return labels[value] ?? value
}
type Data = {
  runs: Run[]
  versions: { id: string; title: string; number: number }[]
  actor: string
  manage: boolean
}
export default function RunsPage() {
  const [data, setData] = useState<Data>(),
    [id, setId] = useState(''),
    [version, setVersion] = useState(''),
    [key, setKey] = useState(''),
    [stopReason, setStopReason] = useState(''),
    [returns, setReturns] = useState<Record<string, string>>({}),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function load() {
    const r = await fetch('/api/org/graph-runs' + location.search, { cache: 'no-store' })
    if (!r.ok) throw Error('Не удалось загрузить запуски')
    const next: Data = await r.json()
    setData(next)
    setId((prev) => prev || next.runs[0]?.id || '')
  }
  useEffect(() => {
    setVersion(new URLSearchParams(location.search).get('version') ?? '')
    setKey(crypto.randomUUID())
    void load().catch((e) => setError(e.message))
  }, [])
  async function send(body: object) {
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/org/graph-runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const d = await r.json()
      if (!r.ok) throw Error(d.message || d.error)
      setId(d.id)
      const { action, nodeId } = body as { action: string; nodeId: string }
      if (action === 'launch') setKey(crypto.randomUUID())
      if (action === 'return') setReturns((prev) => ({ ...prev, [nodeId]: '' }))
      if (action === 'launch' || action === 'stop') {
        setReturns({})
        setStopReason('')
      }
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    } finally {
      setBusy(false)
    }
  }
  const run = id ? data?.runs.find((r) => r.id === id) : data?.runs[0]
  const colors = { pending: '#94a3b8', active: '#2563eb', done: '#15803d', skipped: '#64748b' }
  const act = (action: string, nodeId: string, choice?: 'yes' | 'no') =>
    void send({
      action,
      runId: run?.id,
      nodeId,
      choice,
      reason: action === 'stop' ? stopReason : action === 'return' ? returns[nodeId] : undefined,
    })
  return (
    <main className="mx-auto max-w-6xl space-y-4 p-5 [&_button]:rounded-lg [&_button]:border [&_button]:bg-card [&_button]:px-3 [&_button]:py-2 [&_button:disabled]:opacity-50 [&_input]:rounded-lg [&_input]:border [&_input]:p-2 [&_select]:max-w-full [&_select]:rounded-lg [&_select]:border [&_select]:bg-background [&_select]:p-2 [&_section]:flex [&_section]:flex-wrap [&_section]:items-center [&_section]:gap-3 [&_section]:rounded-xl [&_section]:border [&_section]:bg-card [&_section]:p-4">
      <Link href="/org/processes">Бизнес-процессы</Link>
      <h1 className="text-xl font-semibold">Запуски и история</h1>
      {data && !data.runs.length && <p>Запусков пока нет</p>}
      {data?.manage && <Link href="/org/processes/triggers">Настроить автоматизацию</Link>}
      {error && <p role="alert">{error}</p>}
      {data?.manage &&
        !new URLSearchParams(typeof window === 'undefined' ? '' : window.location.search).has('draft') && (
          <section>
            <select aria-label="Версия" value={version} onChange={(e) => setVersion(e.target.value)}>
              <option value="">Выберите версию</option>
              {data.versions.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.title} v{v.number}
                </option>
              ))}
            </select>
            <details className="text-sm text-muted-foreground">
              <summary className="cursor-pointer">Ключ повторного запроса</summary>
              <input aria-label="Ключ запуска" value={key} onChange={(e) => setKey(e.target.value)} />
              <button onClick={() => setKey(crypto.randomUUID())}>Новый ключ</button>
            </details>
            <button
              disabled={busy || !data.versions.some((v) => v.id === version) || !key}
              onClick={() => void send({ action: 'launch', versionId: version, eventKey: key })}
            >
              Запустить
            </button>
          </section>
        )}
      <select
        aria-label="Запуск"
        disabled={busy}
        value={run?.id ?? ''}
        onChange={(e) => {
          setId(e.target.value)
          setStopReason('')
          setReturns({})
        }}
      >
        {!run && <option value="">Выберите запуск</option>}
        {data?.runs.map((r) => (
          <option key={r.id} value={r.id}>
            {r.version.title} · версия {r.version.number} · {new Date(r.createdAt).toLocaleString('ru-RU')} ·{' '}
            {statusLabel(r.status)} · {r.id.slice(0, 8)}
          </option>
        ))}
      </select>
      <button onClick={() => void load().catch((e) => setError(e.message))}>Обновить</button>
      {run && (
        <>
          <p>
            {statusLabel(run.status)} {run.reason}
          </p>
          {run.wakeAt && <p>Следующая проверка · {new Date(run.wakeAt).toLocaleString('ru-RU')}</p>}
          <details>
            <summary className="cursor-pointer font-medium">Журнал запуска</summary>
            {runHistory(run).map((event, i) => (
              <p key={i}>
                {new Date(event.at).toLocaleString('ru-RU')} · {statusLabel(event.action)} ·{' '}
                {run.version.graph.nodes.find((n) => n.id === event.nodeId)?.title}
                {event.action === 'assign' &&
                  run.work
                    .filter((w) => w.nodeId === event.nodeId)
                    .map((w) => (
                      <span key={w.nodeId}>
                        {' '}
                        · Исполнитель — {w.assignee.name}
                        {event.coveredUserId ? ' (замещение)' : ''} · Согласует {w.reviewer.name}
                        {event.coveredReviewerId ? ' (замещение)' : ''}
                      </span>
                    ))}
                {event.choice && (event.choice === 'yes' ? ' · Да' : ' · Нет')}{' '}
                {event.action === 'checkItem' &&
                  event.index !== undefined &&
                  ' · ' +
                    (event.checked ? 'Отмечено' : 'Снята отметка') +
                    ' «' +
                    (run.version.graph.nodes.find((n) => n.id === event.nodeId)?.checklist?.[event.index] ??
                      event.index + 1) +
                    '»'}
                {event.taskId && ' · Задача ' + event.taskId}
                {event.reason && ' · Причина — ' + event.reason}
              </p>
            ))}
          </details>
          {data?.manage && ['active', 'blocked'].includes(run.status) && (
            <section>
              <label>
                Причина остановки
                <input value={stopReason} onChange={(e) => setStopReason(e.target.value)} />
              </label>
              <button disabled={busy || !stopReason.trim()} onClick={() => act('stop', '')}>
                Остановить запуск
              </button>
              <p>Незавершённые поручения будут отменены. Возобновление невозможно.</p>
            </section>
          )}
          {run.status === 'blocked' && data?.manage && (
            <button disabled={busy} onClick={() => act('retry', '')}>
              Возобновить
            </button>
          )}
          <div className="h-[480px] border rounded">
            <ReactFlow
              key={run.id}
              edgeTypes={processEdgeTypes}
              minZoom={0.04}
              fitView
              fitViewOptions={{ maxZoom: 1 }}
              nodesDraggable={false}
              nodesConnectable={false}
              nodes={run.version.graph.nodes.map((n) => ({
                id: n.id,
                width: 194,
                height: 88,
                sourcePosition: Position.Right,
                targetPosition: Position.Left,
                position: { x: n.x, y: n.y },
                data: { label: n.title + ' · ' + statusLabel(run.state.nodes[n.id]) },
                style: {
                  border:
                    '3px solid ' +
                    (run.status === 'stopped' && run.state.nodes[n.id] === 'active'
                      ? '#64748b'
                      : colors[run.state.nodes[n.id]]),
                  opacity: run.state.nodes[n.id] === 'skipped' ? 0.5 : 1,
                },
              }))}
              edges={run.version.graph.edges.map((e) => ({
                ...processEdge(run.version.graph, e),
                animated: run.state.edges[e.id] === 'taken',
              }))}
            >
              <Background />
              <Controls />
            </ReactFlow>
          </div>
          {run.version.graph.nodes
            .filter((n) => run.status !== 'stopped' && run.state.nodes[n.id] === 'active')
            .map((n) => {
              const w = run.work.find((w) => w.nodeId === n.id)
              const checked = w?.task?.checkedItems ?? []
              const incomplete =
                n.requireChecklist && n.checklist?.some((_, index) => !checked.includes(index))
              return (
                <section key={n.id} className="border rounded p-3">
                  <h2>{n.title}</h2>
                  {n.kind === 'decision' && (data?.manage || data?.actor === run.startedBy) && (
                    <>
                      <button disabled={busy} onClick={() => act('decide', n.id, 'yes')}>
                        Да
                      </button>
                      <button disabled={busy} onClick={() => act('decide', n.id, 'no')}>
                        Нет
                      </button>
                    </>
                  )}
                  {w && (
                    <>
                      <p>
                        Исполнитель — {w.assignee.name} · Согласует {w.reviewer.name} ·{' '}
                        {statusLabel(w.status)} · {new Date(w.dueDate).toLocaleString('ru-RU')}
                      </p>
                      {n.description && (
                        <p className="my-2 whitespace-pre-wrap break-words">{n.description}</p>
                      )}
                      {!!n.checklist?.length && (
                        <fieldset className="my-3 space-y-2 rounded-lg border p-3">
                          <legend className="px-1 text-sm font-medium">
                            Чек-лист · {checked.length} из {n.checklist.length}
                          </legend>
                          {n.checklist.map((item, index) => (
                            <label key={index} className="flex items-start gap-2">
                              <input
                                type="checkbox"
                                className="mt-1"
                                checked={checked.includes(index)}
                                disabled={
                                  busy ||
                                  w.assigneeId !== data?.actor ||
                                  !['working', 'returned'].includes(w.status)
                                }
                                onChange={(e) =>
                                  void send({
                                    action: 'checkItem',
                                    runId: run.id,
                                    nodeId: n.id,
                                    index,
                                    checked: e.target.checked,
                                  })
                                }
                              />
                              <span className="min-w-0 break-words">{item}</span>
                            </label>
                          ))}
                          {incomplete && (
                            <p className="text-sm text-muted-foreground">Для сдачи нужны все отметки.</p>
                          )}
                        </fieldset>
                      )}
                      {w.status === 'returned' && <p>Причина возврата — {lastReturn(w)}</p>}
                      {w.assigneeId === data?.actor && ['working', 'returned'].includes(w.status) && (
                        <button disabled={busy || incomplete} onClick={() => act('submit', n.id)}>
                          На согласование
                        </button>
                      )}
                      {w.reviewerId === data?.actor && w.status === 'review' && (
                        <>
                          <button disabled={busy} onClick={() => act('approve', n.id)}>
                            Согласовать
                          </button>
                          <input
                            aria-label={'Причина возврата — ' + n.title}
                            value={returns[n.id] ?? ''}
                            onChange={(e) => setReturns({ ...returns, [n.id]: e.target.value })}
                          />
                          <button
                            disabled={busy || !returns[n.id]?.trim()}
                            onClick={() => act('return', n.id)}
                          >
                            Вернуть
                          </button>
                        </>
                      )}
                    </>
                  )}
                </section>
              )
            })}
        </>
      )}
    </main>
  )
}
