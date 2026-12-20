'use client'

import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { orgProjectsApi, type Draft, type Workspace, type ProjectTemplate } from '@/lib/api/org-projects'

const input = 'min-w-0 w-full rounded-lg border bg-background px-3 py-2 text-sm'
export default function ProjectForm({
  workspace,
  onTemplates,
  busy,
  save,
  close,
}: {
  workspace: Workspace
  onTemplates: (templates: ProjectTemplate[]) => void
  busy: boolean
  save: (draft: Draft) => void
  close: () => void
}) {
  const { people, templates = [] } = workspace
  function task() {
    return { title: '', assigneeId: '', required: true, due: '' }
  }
  function empty(): Draft {
    return { title: '', outcome: '', leadId: '', deadline: '', observers: [], stages: [] }
  }
  const [draft, set] = useState(empty)
  const [selected, select] = useState('')
  const [pending, setPending] = useState(false)
  const [feedback, notify] = useState('')
  const target = templates.find((t) => t.id === selected)
  function apply(id: string) {
    if (JSON.stringify(draft) !== JSON.stringify(empty()) && !confirm('Заменить текущие поля проекта?'))
      return
    select(id)
    notify('')
    set(structuredClone(templates.find((t) => t.id === id)?.definition ?? empty()))
  }
  async function saveTemplate(archive = false, update = false) {
    if (archive && !confirm('Архивировать шаблон? Созданные проекты сохранятся.')) return
    if (update && !confirm('Заменить шаблон для всей компании?')) return
    setPending(true)
    try {
      const rows = await orgProjectsApi.template(
        archive ? 'archiveTemplate' : 'saveTemplate',
        draft,
        archive || update ? target : undefined,
      )
      onTemplates(rows)
      select(
        archive
          ? ''
          : update
            ? selected
            : (rows.find((t) => !templates.some((old) => old.id === t.id))?.id ?? ''),
      )
      notify(archive ? 'Шаблон архивирован' : 'Шаблон сохранён')
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Не удалось сохранить шаблон')
    } finally {
      setPending(false)
    }
  }
  function change(edit: (next: Draft) => void) {
    const next = structuredClone(draft)
    edit(next)
    next.observers = next.observers.filter(
      (id) => id !== next.leadId && !next.stages.some((s) => s.tasks.some((t) => t.assigneeId === id)),
    )
    set(next)
  }
  const options = people.map((p) => (
    <option key={p.id} value={p.id}>
      {p.name}
    </option>
  ))
  const observers = people.filter(
    (p) => p.id !== draft.leadId && !draft.stages.some((s) => s.tasks.some((t) => t.assigneeId === p.id)),
  )
  return (
    <form
      className="mx-auto max-w-5xl space-y-5 pb-10"
      onSubmit={(e) => {
        e.preventDefault()
        save(draft)
      }}
    >
      <fieldset disabled={busy || pending} className="min-w-0 space-y-5">
        <div className="flex flex-wrap gap-2">
          {!!templates.length && (
            <select
              className={input + ' max-w-xs'}
              value={selected}
              aria-label="Из шаблона"
              onChange={(e) => apply(e.target.value)}
            >
              <option value="">Из шаблона…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          )}
          <Button type="button" variant="outline" onClick={() => void saveTemplate()}>
            Сохранить как шаблон
          </Button>
          {target && (
            <>
              <Button type="button" variant="outline" onClick={() => void saveTemplate(false, true)}>
                Обновить шаблон
              </Button>
              <Button type="button" variant="ghost" onClick={() => void saveTemplate(true)}>
                В архив
              </Button>
            </>
          )}
          <p className="w-full text-sm text-muted-foreground">
            Шаблон сохраняет результат, этапы и задачи. Участников и сроки выбирают для каждого проекта.
          </p>
          {feedback && <p role="status">{feedback}</p>}
        </div>
        <section className="grid gap-4 rounded-xl border bg-card p-5 text-sm md:grid-cols-2">
          <label className="md:col-span-2">
            Название проекта
            <input
              required
              maxLength={180}
              className={input}
              value={draft.title}
              onChange={(e) => set({ ...draft, title: e.target.value })}
            />
          </label>
          <label className="md:col-span-2">
            Ожидаемый результат
            <textarea
              required
              maxLength={1500}
              className={input}
              value={draft.outcome}
              onChange={(e) => set({ ...draft, outcome: e.target.value })}
            />
          </label>
          <label>
            Руководитель
            <select
              className={input}
              required
              value={draft.leadId}
              onChange={(e) => change((d) => (d.leadId = e.target.value))}
            >
              <option value="">Выберите сотрудника</option>
              {options}
            </select>
          </label>
          <label>
            Срок проекта · 18:00 МСК
            <input
              className={input}
              required
              type="date"
              value={draft.deadline}
              onChange={(e) => set({ ...draft, deadline: e.target.value })}
            />
          </label>
          {!!observers.length && (
            <fieldset className="md:col-span-2">
              <legend>Наблюдатели · только просмотр</legend>
              <div className="mt-2 flex max-h-32 flex-wrap gap-3 overflow-auto">
                {observers.map((p) => (
                  <label key={p.id}>
                    <input
                      type="checkbox"
                      checked={draft.observers.includes(p.id)}
                      onChange={(e) =>
                        change(
                          (d) =>
                            (d.observers = e.target.checked
                              ? [...d.observers, p.id]
                              : d.observers.filter((id) => id !== p.id)),
                        )
                      }
                    />{' '}
                    {p.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
        </section>
        <p className="text-sm text-muted-foreground">
          Пустая дата означает срок проекта. Этап завершится, когда выполнены все обязательные задачи.
        </p>
        {draft.stages.map((s, i) => (
          <section key={i} className="space-y-3 rounded-xl border bg-card p-4">
            <div className="flex items-center gap-2 font-semibold">
              <span>{i + 1}.</span>
              <input
                required
                maxLength={180}
                placeholder="Название этапа"
                aria-label="Название этапа"
                className={input}
                value={s.name}
                onChange={(e) => change((d) => (d.stages[i].name = e.target.value))}
              />
              {draft.stages.length > 1 && (
                <button
                  type="button"
                  aria-label="Удалить этап"
                  onClick={() => change((d) => d.stages.splice(i, 1))}
                >
                  <X size={18} />
                </button>
              )}
            </div>
            {s.tasks.map((t, j) => (
              <div
                key={j}
                className="grid items-center gap-2 border-t pt-3 lg:grid-cols-[2fr_1fr_156px_auto_20px]"
              >
                <input
                  className={input}
                  required
                  maxLength={180}
                  aria-label="Задача"
                  placeholder="Что сделать"
                  value={t.title}
                  onChange={(e) => change((d) => (d.stages[i].tasks[j].title = e.target.value))}
                />
                <select
                  className={input}
                  required
                  aria-label="Исполнитель"
                  value={t.assigneeId}
                  onChange={(e) => change((d) => (d.stages[i].tasks[j].assigneeId = e.target.value))}
                >
                  <option value="">Выберите сотрудника</option>
                  {options}
                </select>
                <input
                  type="date"
                  aria-label="Срок задачи"
                  className={input}
                  max={draft.deadline}
                  value={t.due}
                  onChange={(e) => change((d) => (d.stages[i].tasks[j].due = e.target.value))}
                />
                <label className="text-xs">
                  <input
                    type="checkbox"
                    checked={t.required}
                    onChange={(e) => change((d) => (d.stages[i].tasks[j].required = e.target.checked))}
                  />{' '}
                  Обязательная
                </label>
                {s.tasks.length > 1 && (
                  <button
                    type="button"
                    aria-label="Удалить задачу"
                    onClick={() => change((d) => d.stages[i].tasks.splice(j, 1))}
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            ))}
            <Button
              variant="ghost"
              type="button"
              onClick={() => change((d) => d.stages[i].tasks.push(task()))}
            >
              <Plus />
              Задача
            </Button>
          </section>
        ))}
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={draft.stages.length >= 20}
            onClick={() => change((d) => d.stages.push({ name: '', tasks: [task()] }))}
          >
            <Plus />
            Этап
          </Button>
          <Button type="button" variant="ghost" className="ml-auto" onClick={close}>
            Отмена
          </Button>
          <Button
            type="submit"
            disabled={
              !draft.stages.length ||
              !draft.leadId ||
              draft.stages.some((s) => s.tasks.some((t) => !t.assigneeId))
            }
          >
            Создать проект
          </Button>
        </div>
      </fieldset>
    </form>
  )
}
