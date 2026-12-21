'use client'
import { useEffect, useState } from 'react'
import Link from 'next/link'
type Rule = {
  id: string
  versionId: string
  actorId: string
  stageId: string | null
  nextAt: string | null
  intervalMinutes: number | null
  enabled: boolean
}
type Data = {
  rules: Rule[]
  versions: { id: string; title: string; number: number; draft: { pausedAt: string | null } }[]
  stages: { id: string; name: string; pipelineId: string }[]
  actors: { id: string; name: string }[]
}
const blank = {
  id: '',
  versionId: '',
  actorId: '',
  kind: 'stage',
  stageId: '',
  nextAt: '',
  intervalMinutes: 60,
  enabled: true,
}
function localDate(s: string) {
  const d = new Date(s)
  return new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
}
export default function TriggersPage() {
  const [data, setData] = useState<Data>(),
    [form, setForm] = useState(blank),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function load() {
    const r = await fetch('/api/org/graph-triggers', { cache: 'no-store' })
    if (!r.ok) throw Error('Настройки недоступны')
    setData(await r.json())
  }
  useEffect(() => {
    setForm({ ...blank, versionId: new URLSearchParams(location.search).get('version') ?? '' })
    void load().catch((e) => setError(e.message))
  }, [])
  async function send(body: object) {
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/org/graph-triggers', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const d = await r.json()
      if (!r.ok) throw Error(d.error)
      await load()
      setForm(blank)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    } finally {
      setBusy(false)
    }
  }
  function save() {
    try {
      void send({
        action: form.id ? 'update' : 'create',
        id: form.id,
        versionId: form.versionId,
        actorId: form.actorId,
        enabled: form.enabled,
        kind: form.kind,
        ...(form.kind === 'stage'
          ? { stageId: form.stageId }
          : { nextAt: new Date(form.nextAt).toISOString(), intervalMinutes: form.intervalMinutes }),
      })
    } catch {
      setError('Укажите корректную дату')
    }
  }
  return (
    <main className="space-y-4 p-4">
      <Link href="/org/processes">← Бизнес-процессы</Link>
      <h1>Автоматизация процессов</h1>
      <p>Расписание требует серверного планировщика. Время в форме — локальное время браузера.</p>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <section className="grid gap-3 max-w-xl">
            <label>
              Опубликованная версия
              <select
                value={form.versionId}
                onChange={(e) => setForm({ ...form, versionId: e.target.value })}
              >
                <option value="">Выберите</option>
                {data.versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.title} v{v.number}
                    {v.draft.pausedAt ? ' · на паузе' : ''}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Инициатор запуска
              <select value={form.actorId} onChange={(e) => setForm({ ...form, actorId: e.target.value })}>
                <option value="">Выберите</option>
                {data.actors.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Событие
              <select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
                <option value="stage">Переход CRM</option>
                <option value="schedule">Расписание</option>
              </select>
            </label>
            {form.kind === 'stage' ? (
              <label>
                Этап CRM
                <select value={form.stageId} onChange={(e) => setForm({ ...form, stageId: e.target.value })}>
                  <option value="">Выберите</option>
                  {data.stages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.pipelineId})
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label>
                  Первый запуск
                  <input
                    type="datetime-local"
                    value={form.nextAt}
                    onChange={(e) => setForm({ ...form, nextAt: e.target.value })}
                  />
                </label>
                <label>
                  Интервал, минут
                  <input
                    type="number"
                    min={1}
                    max={525600}
                    value={form.intervalMinutes}
                    onChange={(e) => setForm({ ...form, intervalMinutes: Number(e.target.value) })}
                  />
                </label>
              </>
            )}
            <label>
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm({ ...form, enabled: e.target.checked })}
              />{' '}
              Включено
            </label>
            <button
              disabled={
                busy ||
                !form.versionId ||
                !form.actorId ||
                (form.kind === 'stage' ? !form.stageId : !form.nextAt)
              }
              onClick={save}
            >
              {form.id ? 'Сохранить изменения' : 'Создать правило'}
            </button>
            <button onClick={() => setForm(blank)}>Новое правило</button>
          </section>
          {data.rules.map((r) => (
            <section key={r.id} className="border rounded p-3">
              <p>
                {data.versions.find((v) => v.id === r.versionId)?.draft.pausedAt &&
                  'Запуски приостановлены · '}
                {data.versions.find((v) => v.id === r.versionId)?.title} ·{' '}
                {r.enabled ? 'Включено' : 'Отключено'}
              </p>
              <p>
                {r.stageId
                  ? data.stages.find((s) => s.id === r.stageId)?.name
                  : new Date(r.nextAt!).toLocaleString('ru-RU') + ' / ' + r.intervalMinutes + ' мин'}{' '}
                · {data.actors.find((a) => a.id === r.actorId)?.name ?? r.actorId}
              </p>
              <button
                disabled={busy}
                onClick={() =>
                  setForm({
                    id: r.id,
                    versionId: r.versionId,
                    actorId: r.actorId,
                    kind: r.stageId ? 'stage' : 'schedule',
                    stageId: r.stageId ?? '',
                    nextAt: r.nextAt ? localDate(r.nextAt) : '',
                    intervalMinutes: r.intervalMinutes ?? 60,
                    enabled: r.enabled,
                  })
                }
              >
                Редактировать
              </button>{' '}
              <button
                disabled={busy}
                onClick={() => void send({ action: 'toggle', id: r.id, enabled: !r.enabled })}
              >
                {r.enabled ? 'Отключить' : 'Включить'}
              </button>
            </section>
          ))}
        </>
      )}
    </main>
  )
}
