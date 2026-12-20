'use client'
import { useEffect, useState } from 'react'
import { ProcessRegistry } from '@/components/org/process-registry'
import { Button } from '@/components/ui/button'
type Draft = { title: string; functionId: string; hours: number }
type Step = Draft & {
  id: string
  status: string
  assigneeId: string
  reviewerId: string
  dueDate: string
  taskId: string | null
  journal: { action: string; actorId: string; at: string; comment?: string }[]
}
type Data = {
  manage: boolean
  actor: string
  functions: { id: string; name: string }[]
  templates: { id: string; title: string; versions: { number: number; definition: Draft[] }[] }[]
  runs: {
    id: string
    status: string
    version: { number: number; template: { title: string } }
    steps: Step[]
  }[]
}
export default function ProcessesPage() {
  const [data, setData] = useState<Data>()
  const [title, setTitle] = useState('')
  const [draft, setDraft] = useState<Draft[]>([])
  const [templateId, setTemplateId] = useState('')
  const [launchId, setLaunchId] = useState('')
  const [launchKey, setLaunchKey] = useState('')
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function load() {
    const r = await fetch('/api/org/processes', { cache: 'no-store' })
    if (!r.ok) throw Error('Не удалось загрузить процессы')
    setData(await r.json())
  }
  useEffect(() => {
    void load().catch((e) => setError(e.message))
  }, [])
  async function send(body: object) {
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/org/processes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      if (!r.ok) throw Error((await r.json()).message || 'Операция недоступна')
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Ошибка')
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="mx-auto max-w-6xl space-y-5 p-5 [&_input]:rounded-lg [&_input]:border [&_input]:p-2 [&_select]:rounded-lg [&_select]:border [&_select]:bg-background [&_select]:p-2">
      <h1 className="text-xl font-semibold">Бизнес-процессы</h1>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p>Загрузка процессов…</p>}
      {data && <ProcessRegistry manage={data.manage} templates={data.templates} />}
      {data?.manage && (
        <details className="space-y-3 rounded-xl border bg-card p-4">
          <summary className="cursor-pointer font-medium">Последовательные шаблоны и ручной запуск</summary>
          <select
            aria-label="Шаблон для новой версии"
            value={templateId}
            onChange={(e) => {
              setTemplateId(e.target.value)
              const t = data.templates.find((t) => t.id === e.target.value)
              if (!t) {
                setTitle('')
                setDraft([])
              } else {
                setTitle(t.title)
                setDraft(t.versions[0]?.definition ?? [])
              }
            }}
          >
            <option value="">Новый шаблон</option>
            {data.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </select>
          <input
            aria-label="Название процесса"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className="block rounded border bg-background p-2"
          />
          {draft.map((step, i) => (
            <div key={i} className="flex flex-wrap gap-2">
              <input
                aria-label={'Название шага ' + (i + 1)}
                value={step.title}
                onChange={(e) =>
                  setDraft((d) => d.map((s, j) => (j === i ? { ...s, title: e.target.value } : s)))
                }
              />
              <select
                aria-label={'Функция шага ' + (i + 1)}
                value={step.functionId}
                onChange={(e) =>
                  setDraft((d) => d.map((s, j) => (j === i ? { ...s, functionId: e.target.value } : s)))
                }
              >
                <option value="">Выберите функцию</option>
                {data.functions.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <input
                aria-label={'Часы шага ' + (i + 1)}
                type="number"
                min={1}
                max={720}
                value={step.hours}
                onChange={(e) =>
                  setDraft((d) => d.map((s, j) => (j === i ? { ...s, hours: Number(e.target.value) } : s)))
                }
              />
              <Button variant="outline" onClick={() => setDraft((d) => d.filter((_, j) => j !== i))}>
                Удалить
              </Button>
            </div>
          ))}
          <Button
            variant="outline"
            disabled={draft.length >= 30}
            onClick={() => setDraft((d) => [...d, { title: '', functionId: '', hours: 24 }])}
          >
            Добавить шаг
          </Button>{' '}
          <Button
            disabled={
              busy || !title.trim() || !draft.length || draft.some((s) => !s.functionId || !s.title.trim())
            }
            onClick={() =>
              void send({ action: 'publish', templateId: templateId || undefined, title, steps: draft })
            }
          >
            Опубликовать версию
          </Button>
          <h2>Ручной запуск</h2>
          <select
            aria-label="Опубликованный шаблон"
            value={launchId}
            onChange={(e) => setLaunchId(e.target.value)}
          >
            <option value="">Выберите шаблон</option>
            {data.templates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title} v{t.versions[0]?.number}
              </option>
            ))}
          </select>
          <input
            aria-label="Ключ запуска"
            value={launchKey}
            onChange={(e) => setLaunchKey(e.target.value)}
            placeholder="Уникальный ключ"
          />
          <Button variant="outline" onClick={() => setLaunchKey(crypto.randomUUID())}>
            Новый ключ
          </Button>
          <Button
            disabled={busy || !launchId || !launchKey.trim()}
            onClick={() => void send({ action: 'launch', templateId: launchId, launchKey })}
          >
            Запустить
          </Button>
        </details>
      )}
      <Button variant="outline" disabled={busy} onClick={() => void load().catch((e) => setError(e.message))}>
        Обновить
      </Button>
      {data?.runs.map((run) => (
        <section key={run.id} className="space-y-2 rounded border p-3">
          <h2>
            {run.version.template.title} · v{run.version.number} · {run.status}
          </h2>
          {run.steps.map((step) => (
            <article key={step.id} className="rounded border p-2">
              <p>
                {step.title} · {step.status} · {new Date(step.dueDate).toLocaleString('ru-RU')}
              </p>
              {step.taskId && <a href="/tasks">Задача в списке задач</a>}
              {step.assigneeId === data.actor && ['working', 'returned'].includes(step.status) && (
                <Button
                  disabled={busy}
                  onClick={() => void send({ action: 'submit', runId: run.id, stepId: step.id })}
                >
                  На согласование
                </Button>
              )}
              {step.reviewerId === data.actor && step.status === 'review' && (
                <div>
                  <Button
                    disabled={busy}
                    onClick={() => void send({ action: 'approve', runId: run.id, stepId: step.id })}
                  >
                    Согласовать
                  </Button>
                  <input
                    aria-label="Причина возврата"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                  />
                  <Button
                    disabled={busy || !reason.trim()}
                    onClick={() => void send({ action: 'return', runId: run.id, stepId: step.id, reason })}
                  >
                    Вернуть
                  </Button>
                </div>
              )}
              {step.journal.map((event, i) => (
                <p key={i} className="text-xs">
                  {event.action} · {event.actorId} · {new Date(event.at).toLocaleString('ru-RU')}{' '}
                  {event.comment}
                </p>
              ))}
            </article>
          ))}
        </section>
      ))}
    </main>
  )
}
