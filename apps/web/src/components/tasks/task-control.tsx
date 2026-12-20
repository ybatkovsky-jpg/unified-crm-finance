'use client'
import { useState, useEffect } from 'react'

type Employee = { id: string; name: string | null; email: string; isActive: boolean; roleCodes: string[] }
export function useEmployees(enabled: boolean) {
  const [people, set] = useState<Employee[]>([])
  useEffect(() => {
    if (!enabled) return
    const abort = new AbortController()
    void fetch('/api/users', { signal: abort.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((v) => set(v?.data?.filter((p: Employee) => p.isActive) ?? []))
      .catch(() => {})
    return () => abort.abort()
  }, [enabled])
  return people
}
export const emptyOrder = {
  org: false,
  checklist: '',
  requiresAcceptance: false,
  requiresReview: false,
  assigneeId: '',
  reviewerId: '',
}
export function OrderFields({
  value: v,
  onChange,
  people,
  me,
}: {
  value: typeof emptyOrder
  onChange: (v: typeof emptyOrder) => void
  people: Employee[]
  me: string
}) {
  const options = people.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name || p.email}
    </option>
  ))
  return (
    <fieldset className="grid gap-2 text-sm">
      <label>
        <input
          type="checkbox"
          checked={v.org}
          onChange={(e) => onChange({ ...emptyOrder, org: e.target.checked })}
        />{' '}
        Организационное поручение
      </label>
      {v.org && (
        <>
          <label>
            Исполнитель{' '}
            <select
              className="border rounded p-1"
              value={v.assigneeId}
              onChange={(e) => onChange({ ...v, assigneeId: e.target.value })}
            >
              <option value="">Я</option>
              {options}
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={v.requiresAcceptance}
              onChange={(e) => onChange({ ...v, requiresAcceptance: e.target.checked })}
            />{' '}
            Требуется принятие исполнителем
          </label>
          <label>
            <input
              type="checkbox"
              checked={v.requiresReview}
              onChange={(e) => onChange({ ...v, requiresReview: e.target.checked })}
            />{' '}
            Требуется проверка результата
          </label>
          <label>
            Чек-лист (один пункт на строку)
            <textarea
              className="block border rounded p-1 w-full"
              value={v.checklist}
              onChange={(e) => onChange({ ...v, checklist: e.target.value })}
            />
          </label>
          {v.requiresReview && (
            <>
              <label>
                Проверяющий{' '}
                <select
                  className="border rounded p-1"
                  value={v.reviewerId}
                  onChange={(e) => onChange({ ...v, reviewerId: e.target.value })}
                >
                  <option value="">Я</option>
                  {options}
                </select>
              </label>
              {(v.assigneeId || me) === (v.reviewerId || me) && (
                <p role="alert">Исполнитель и проверяющий должны быть разными сотрудниками.</p>
              )}
            </>
          )}
        </>
      )}
    </fieldset>
  )
}

export interface Participation {
  permissions?: { readOnly: boolean; watching: boolean; executor: boolean; manage: boolean; review: boolean }
  observers?: { userId: string; user: { name: string | null } }[]
  control?: {
    phase: string
    requiresReview: boolean
    reviewerId: string | null
    reviewer: { name: string | null } | null
    events: {
      id: number
      action: string
      comment: string | null
      createdAt: string
      actor: { name: string | null }
    }[]
  } | null
}
const labels: Record<string, string> = {
  pending: 'Ожидает принятия',
  working: 'В работе',
  review: 'На проверке',
  returned: 'На доработке',
  done: 'Завершено',
}
const verbs: Record<string, string> = {
  create: 'Создано',
  enableReview: 'Включены принятие и проверка результата',
  accept: 'Принято в работу',
  submit: 'Результат',
  approve: 'Результат принят',
  return: 'Возвращено',
  finish: 'Завершено',
}
export function TaskControlPanel({
  task,
  refresh,
  people,
}: {
  task: Participation & { id: string; type: string; status: string; templateId?: string | null; checkedItems?: number[]; assigneeId?: string | null; createdBy?: string }
  refresh: () => Promise<void>
  people: Employee[]
}) {
  const [comment, setComment] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [ids, setIds] = useState(() => task.observers?.map((o) => o.userId) ?? [])
  const { permissions: p, control: c } = task
  if (task.type !== 'org' || !p) return null
  async function send(action: string) {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/tasks/' + encodeURIComponent(task.id) + '/control', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          action === 'observers'
            ? { action, userIds: ids }
            : action === 'enableReview'
              ? { action, expectedAssigneeId: task.assigneeId }
              : { action, comment, eventId: c?.events.at(-1)?.id },
        ),
      })
      if (!res.ok) {
        const v = await res.json()
        throw new Error(v.message || v.error)
      }
      setComment('')
      await refresh()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Действие не выполнено')
    } finally {
      setBusy(false)
    }
  }
  const button = (action: string, title: string, required = false) => (
    <button
      type="button"
      className="rounded border px-2 py-1 disabled:opacity-50"
      disabled={busy || (required && !comment.trim())}
      onClick={() => void send(action)}
    >
      {title}
    </button>
  )
  const work = p.executor && c && ['working', 'returned'].includes(c.phase)
  const review = p.review && c?.phase === 'review'
  const last = c?.events.filter((e) => e.comment).slice(-1)[0]
  return (
    <div className="grid gap-1 my-1 text-xs break-words">
      {!c && p.manage && !p.executor && task.templateId && task.assigneeId && task.status === 'todo' && !task.checkedItems?.length &&
        <details>
          <summary className="cursor-pointer font-medium text-primary">Взять на контроль</summary>
          <p className="my-2">Исполнитель должен принять эту задачу и отправить вам результат. Остальные повторения не изменятся.</p>
          {button('enableReview', 'Включить проверку')}
        </details>}
      {p.watching && <span>Наблюдаю · только чтение</span>}
      {c && (
        <>
          <strong>
            {labels[c.phase]} {c.reviewer?.name && ' · Проверяет ' + c.reviewer.name}
          </strong>
          {last && (
            <p>
              {verbs[last.action]} · {last.comment}
            </p>
          )}
          <details>
            <summary>История поручения</summary>
            {c.events.map((e) => (
              <p key={e.id}>
                {new Date(e.createdAt).toLocaleString('ru-RU')} · {e.actor.name} · {verbs[e.action]}{' '}
                {e.comment}
              </p>
            ))}
          </details>
          {p.executor && c.phase === 'pending' && button('accept', 'Принять в работу')}
          {(work || review) && (
            <textarea
              className="border rounded p-1"
              aria-label="Результат или комментарий"
              placeholder={review ? 'Комментарий к проверке' : 'Результат работы'}
              maxLength={4000}
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          )}
          {work && (c.requiresReview ? button('submit', 'На проверку', true) : button('finish', 'Завершить'))}
          {review && (
            <div className="flex flex-wrap gap-1">
              {button('approve', 'Принять результат')}
              {button('return', 'Вернуть на доработку', true)}
            </div>
          )}
        </>
      )}
      {p.manage && (
        <details>
          <summary>Наблюдатели ({task.observers?.length ?? 0})</summary>
          <div className="max-h-40 overflow-auto">
            {people
              .filter(
                (u) =>
                  ![task.assigneeId, task.createdBy, c?.reviewerId].includes(u.id) &&
                  !u.roleCodes.some((r) => ['admin', 'director'].includes(r)),
              )
              .map((u) => (
                <label key={u.id} className="block">
                  <input
                    type="checkbox"
                    checked={ids.includes(u.id)}
                    onChange={(e) =>
                      setIds(e.target.checked ? [...ids, u.id] : ids.filter((i) => i !== u.id))
                    }
                  />{' '}
                  {u.name || u.email}
                </label>
              ))}
          </div>
          {people.length ? (
            button('observers', 'Сохранить наблюдателей')
          ) : (
            <p>Список сотрудников недоступен</p>
          )}
        </details>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
