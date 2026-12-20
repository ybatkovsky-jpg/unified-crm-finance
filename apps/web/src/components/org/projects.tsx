'use client'

import { useEffect, useState } from 'react'
import { Columns3, List, Plus, RefreshCw } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ApiClientError } from '@/lib/api/shared'
import {
  orgProjectsApi,
  projectFilters,
  projectMatches,
  progress,
  statuses,
  type ProjectTask,
  type Status,
  type Workspace,
} from '@/lib/api/org-projects'
import ProjectForm from './project-form'
import ProjectGantt from './project-gantt'
import ProjectCollaboration from './project-collaboration'

const date = (value: string) =>
  new Date(value).toLocaleDateString('ru-RU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'Europe/Moscow',
  })

export default function Projects() {
  const [data, set] = useState<Workspace>()
  const [active, pick] = useState('')
  const [form, open] = useState(false)
  const [board, toggle] = useState(false)
  const [gantt, setGantt] = useState(false)
  const [error, report] = useState('')
  const [busy, lock] = useState(false)
  async function run(action?: () => Promise<void>) {
    report('')
    lock(true)
    try {
      await action?.()
      set(await orgProjectsApi.list())
    } catch (e) {
      report(e instanceof ApiClientError ? e.message : 'Не удалось обновить проекты. Повторите попытку.')
    } finally {
      lock(false)
    }
  }
  useEffect(() => {
    void run()
  }, [])
  const [filter, setFilter] = useState<keyof typeof projectFilters>('all')
  const [query, setQuery] = useState('')
  const projects = data?.projects.filter(p => projectMatches(p,data.actor,filter) &&
    [p.title,p.outcome,'ВП-'+p.number].some(s => s.toLocaleLowerCase('ru').includes(query.trim().toLocaleLowerCase('ru')))) ?? []
  const project = projects.find((p) => p.id === active) ?? projects[0]
  const lead = project?.members.find((m) => m.role === 'lead')?.user
  const observers = project?.members.filter((m) => m.role === 'observer').map((m) => m.user.name)
  const items = project?.stages.flatMap((s) => s.tasks) ?? []
  const summary = progress(items)

  const hierarchyEditable = !!data && (data.manage || data.actor === lead?.id)

  function card(task: ProjectTask) {
    if (!project || !data) return null
    const editable = data.manage || data.actor === lead?.id || data.actor === task.assigneeId
    const overdue = task.status !== 'done' && Date.parse(task.dueDate) < Date.now()
    return (
      <article
        key={task.id}
        className={
          'flex min-w-0 gap-3 bg-card p-4 text-sm ' +
          (board ? 'flex-col rounded-xl border shadow-sm' : 'flex-wrap items-center border-t')
        }
      >
        <div className="min-w-0 flex-1">
          {board && (
            <div className="mb-1 text-xs text-muted-foreground">
              {project.stages.find((s) => s.id === task.orgStageId)?.name}
            </div>
          )}
          <p className="font-medium [overflow-wrap:anywhere]">{task.title}</p>
          {(task.orgPredecessors ?? []).map(({ predecessorId }) => (
            <div key={predecessorId} className="flex items-center gap-2 text-xs">
              <span>Зависит от: {items.find(t => t.id === predecessorId)?.title ?? predecessorId}</span>
              {hierarchyEditable && <button type="button" disabled={busy} className="underline" aria-label={'Удалить зависимость ' + predecessorId} onClick={() => void run(async () => { await orgProjectsApi.dependency(project.id, predecessorId, task.id, 'remove') })}>Удалить</button>}
            </div>
          ))}
          {(task.orgSuccessors ?? []).map(({ successorId }) => (
            <p key={successorId} className="text-xs text-muted-foreground">Предшествует: {items.find(t => t.id === successorId)?.title ?? successorId}</p>
          ))}
          {hierarchyEditable && (
            <select aria-label={'Добавить зависимость · ' + task.title} className="mt-2 max-w-full rounded border bg-background p-1 text-xs" disabled={busy} value="" onChange={e => {
              const predecessorId = e.target.value
              if (predecessorId) void run(async () => { await orgProjectsApi.dependency(project.id, predecessorId, task.id, 'add') })
            }}>
              <option value="">Добавить предшественника…</option>
              {items.filter(t => t.id !== task.id && !(task.orgPredecessors ?? []).some(link => link.predecessorId === t.id)).map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          )}
          {(task.orgSubtaskParents ?? []).map(({ parentId }) => (
            <p key={parentId} className="text-xs text-muted-foreground">Подзадача: {items.find(t => t.id === parentId)?.title ?? parentId}</p>
          ))}
          {(task.orgSubtasks ?? []).map(({ childId }) => (
            <div key={childId} className="flex items-center gap-2 text-xs">
              <span>↳ {items.find(t => t.id === childId)?.title ?? childId}</span>
              {hierarchyEditable && <button type="button" disabled={busy} className="underline" aria-label={'Отвязать подзадачу ' + (items.find(t => t.id === childId)?.title ?? childId)} onClick={() => void run(async () => { await orgProjectsApi.subtask(project.id, task.id, childId, 'remove') })}>Отвязать</button>}
            </div>
          ))}
          {hierarchyEditable && (
            <select aria-label={'Добавить подзадачу · ' + task.title} className="mt-2 max-w-full rounded border bg-background p-1 text-xs" disabled={busy} value="" onChange={e => {
              const childId = e.target.value
              if (childId) void run(async () => { await orgProjectsApi.subtask(project.id, task.id, childId, 'add') })
            }}>
              <option value="">Добавить подзадачу…</option>
              {items.filter(t => t.id !== task.id && !(task.orgSubtasks ?? []).some(link => link.childId === t.id)).map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          )}
          <p className="mt-1 text-xs text-muted-foreground">
            {project.members.find((m) => m.user.id === task.assigneeId)?.user.name}
            {!task.orgRequired && ' · дополнительная'}
          </p>
        </div>
        <span className={overdue ? 'text-destructive' : 'text-muted-foreground'}>{date(task.dueDate)}</span>
        {editable ? (
          <select
            aria-label={'Статус · ' + task.title}
            className="rounded-lg border bg-background p-2 text-xs"
            disabled={busy}
            value={task.status}
            onChange={(e) => {
              const next = e.target.value as Status
              void run(async () => {
                await orgProjectsApi.move(project.id, task, next)
              })
            }}
          >
            {Object.entries(statuses).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </select>
        ) : (
          <span className="text-xs">{statuses[task.status]}</span>
        )}
      </article>
    )
  }

  return (
    <main className="mx-auto max-w-7xl space-y-5 p-4 md:p-7">
      <header className="flex flex-wrap items-center gap-3">
        <h1 className="mr-auto text-2xl font-semibold tracking-tight">
          {form ? 'Новый внутренний проект' : 'Внутренние проекты'}
        </h1>
        {!form && (
          <Button variant="outline" aria-label="Обновить" disabled={busy} onClick={() => run()}>
            <RefreshCw />
          </Button>
        )}
        {!form && data?.manage && (
          <Button
            disabled={busy}
            onClick={() => {
              report('')
              open(true)
            }}
          >
            <Plus />
            Новый проект
          </Button>
        )}
      </header>
      {error && (
        <div
          role="alert"
          className="sticky top-2 z-10 rounded-xl border border-destructive bg-card p-3 text-destructive"
        >
          {error}
        </div>
      )}
      {data && !form && <div className="flex flex-wrap items-center gap-2">
        {(Object.keys(projectFilters) as (keyof typeof projectFilters)[]).map(key =>
          <Button key={key} variant={filter === key ? 'default':'outline'} size="sm"
            aria-pressed={filter === key} onClick={() => setFilter(key)}>
            {projectFilters[key]} · {data.projects.filter(p => projectMatches(p,data.actor,key)).length}
          </Button>)}
        <input type="search" className="min-w-0 flex-1 rounded-lg border bg-background px-3 py-2 text-sm"
          placeholder="Название, результат или номер" aria-label="Поиск проектов" value={query} onChange={e=>setQuery(e.target.value)}/>
      </div>}
      {!data && !error && <p>Загрузка проектов…</p>}
      {data &&
        (form ? (
          <ProjectForm
            workspace={data}
            onTemplates={templates => set({ ...data, templates })}
            busy={busy}
            close={() => {
              report('')
              open(false)
            }}
            save={(d) =>
              run(async () => {
                const created = await orgProjectsApi.create(d)
                setFilter("all")
                setQuery("")
                pick(created.id)
                open(false)
              })
            }
          />
        ) : !project ? (
          <p className="rounded-xl border border-dashed p-12 text-center">{data.projects.length ? 'По выбранным условиям проектов нет.' : 'Пока нет доступных проектов.'}</p>
        ) : (
          <div className="grid items-start gap-5 lg:grid-cols-[240px_minmax(0,1fr)]">
            <aside className="space-y-2">
              {projects.map((p) => {
                const { percent } = progress(p.stages.flatMap((s) => s.tasks))
                return (
                  <button
                    key={p.id}
                    onClick={() => pick(p.id)}
                    aria-pressed={p.id === project.id}
                    className="block w-full rounded-xl border bg-card p-4 text-left aria-pressed:border-primary aria-pressed:bg-primary/5"
                  >
                    <div className="flex justify-between text-xs text-muted-foreground">
                      <span>ВП-{p.number}</span>
                      {percent}%
                    </div>
                    <div className="my-2 font-semibold [overflow-wrap:anywhere]">{p.title}</div>
                    <div className="h-1 overflow-hidden rounded-full bg-muted">
                      <div className="h-full bg-primary" style={{ width: percent + '%' }} />
                    </div>
                  </button>
                )
              })}
            </aside>
            <div className="min-w-0 space-y-4">
              <section className="rounded-2xl bg-slate-900 p-6 text-white [overflow-wrap:anywhere]">
                <div className="flex flex-wrap justify-between gap-3">
                  <div className="flex-1">
                    <h2 className="text-xl font-semibold">{project.title}</h2>
                    <p className="mt-2 text-sm text-slate-300">{project.outcome}</p>
                  </div>
                  <strong className="text-4xl font-medium text-amber-300">{summary.percent}%</strong>
                </div>
                <div className="my-4 h-2 rounded-full bg-white/15">
                  <div
                    className="h-full rounded-full bg-amber-300"
                    style={{ width: summary.percent + '%' }}
                  />
                </div>
                <div className="flex flex-wrap justify-between gap-2 text-sm">
                  <span>
                    {lead?.name} · до {date(project.deadline)}
                  </span>
                  <span>
                    {summary.done} из {summary.total} обязательных задач
                  </span>
                </div>
                {!!observers?.length && (
                  <p className="mt-2 text-xs text-slate-300">Наблюдатели · {observers.join(', ')}</p>
                )}
              </section>
              <ProjectCollaboration key={project.id} projectId={project.id} />
              <div className="flex gap-2">
                <Button variant={board || gantt ? 'outline' : 'default'} onClick={() => { toggle(false); setGantt(false) }}>
                  <List />
                  По этапам
                </Button>
                <Button variant={board && !gantt ? 'default' : 'outline'} onClick={() => { toggle(true); setGantt(false) }}>
                  <Columns3 />
                  Канбан
                </Button>
                <Button variant={gantt ? "default" : "outline"} onClick={() => setGantt(true)}>Гант</Button>
              </div>
              {gantt ? <ProjectGantt project={project} /> : board ? (
                <div className="grid gap-3 xl:grid-cols-3">
                  {Object.entries(statuses).map(([key, title]) => {
                    const rows = items.filter((t) => t.status === key)
                    return (
                      <section key={key} className="min-w-0 space-y-2 rounded-xl bg-muted p-3">
                        <h3 className="p-1 text-sm font-semibold">
                          {title} · {rows.length}
                        </h3>
                        {rows.map(card)}
                        {!rows.length && <p className="p-3 text-sm text-muted-foreground">Нет задач</p>}
                      </section>
                    )
                  })}
                </div>
              ) : (
                project.stages.map((s, i) => {
                  const stage = progress(s.tasks)
                  return (
                    <section key={s.id} className="overflow-hidden rounded-xl border">
                      <h3 className="flex flex-wrap justify-between gap-2 bg-muted p-4 text-sm font-semibold [overflow-wrap:anywhere]">
                        <span>
                          {i + 1}. {s.name}
                        </span>
                        <span
                          className={stage.percent === 100 ? 'text-emerald-600' : 'text-muted-foreground'}
                        >
                          {stage.percent === 100 ? 'Этап завершён' : stage.done + ' / ' + stage.total}
                        </span>
                      </h3>
                      {s.tasks.map(card)}
                    </section>
                  )
                })
              )}
            </div>
          </div>
        ))}
    </main>
  )
}
