"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import type { learningOverview, bulkAssign } from "@/lib/db/learning"
import type { LearningMaterial } from "@/lib/learning/program"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"

type Overview = Awaited<ReturnType<typeof learningOverview>>
type Attempt = { id: string; number: number; questions: { id: string; prompt: string; options: string[]; type?: 'choice' | 'ordering' | 'matching'; right?: string[] }[]; answers: Record<string, number[]> }
type Active = { assignmentId: string; attempt: Attempt }

export async function learningRequest(body?: Record<string, unknown>) {
  const response = await fetch("/api/learning", body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  } : { cache: "no-store" })
  const data = await response.json()
  if (!response.ok) throw new Error(data.message || data.error || "Не удалось выполнить действие.")
  return data
}

export function MaterialContent({ material }: { material: LearningMaterial }) {
  return <article className="space-y-3">
    <h3 className="font-semibold">{material.title}</h3>
    <p className="text-sm text-muted-foreground">{material.category}</p>
    <div className="whitespace-pre-wrap break-words leading-relaxed text-sm">{material.content}</div>
    <Link href={material.path} className={buttonVariants({ variant: "outline", size: "sm" })}>Открыть раздел CRM</Link>
  </article>
}

export function LearningCenter({ programId }: { programId?: string }) {
  const [data, setData] = useState<Overview>()
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState<Active>()
  const [feedback, setFeedback] = useState("")
  const [draft, setDraft] = useState("")
  const [retireReason,setRetireReason]=useState<Record<string,string>>({})
  const [selectedUser, setSelectedUser] = useState("")
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [bulkPreview, setBulkPreview] = useState<Awaited<ReturnType<typeof bulkAssign>>>()
  const [publication, setPublication] = useState<{ id: string; count: number }>()

  async function refresh() {
    try {
      const updated: Overview = await learningRequest()
      setData(updated)
      setActive(previous => previous && updated.assignments.some(a =>
        a.id === previous.assignmentId && a.roleAllowed && !a.retiredAt && !a.completedAt) ? previous : undefined)
    }
    catch (err) { setError(err instanceof Error ? err.message : "Не удалось загрузить обучение.") }
  }

  useEffect(() => { void refresh() }, [])

  async function action(body: Record<string, unknown>, after?: (result: any) => void) {
    setBusy(true); setError(""); setFeedback("")
    try {
      const result = await learningRequest(body)
      after?.(result)
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выполнить действие.")
    } finally { setBusy(false) }
  }

  async function changeAnswer(questionId: string, index: number, checked: boolean) {
    if (!active) return
    const old = active.attempt.answers[questionId] ?? []
    await changeSequence(questionId, checked ? [...old, index] : old.filter(v => v !== index))
  }

  async function changeSequence(questionId: string, sequence: number[]) {
    if (!active) return
    const answers = { ...active.attempt.answers, [questionId]: sequence }
    setActive({ ...active, attempt: { ...active.attempt, answers } })
    setBusy(true); setError("")
    try { await learningRequest({ action: "save", id: active.assignmentId, attemptId: active.attempt.id, answers }) }
    catch (err) { setError(err instanceof Error ? err.message : "Ответ пока не сохранён. Повторите сохранение.") }
    finally { setBusy(false) }
  }

  const search = query.trim().toLocaleLowerCase("ru")
  const catalog = data?.catalog.filter(p => !programId || p.id === programId).flatMap(program => program.materials.map(material => ({ ...material, version: program.version, programId: program.id })))
    .filter(material => [material.title, material.category, material.content, material.path].join(" ").toLocaleLowerCase("ru").includes(search)) ?? []

  return <div className="mx-auto max-w-6xl space-y-6 p-2 sm:p-4">
    <div>
      <h1 className="text-2xl font-semibold">База знаний и обучение</h1>
      <p className="text-muted-foreground text-sm">Назначенные программы, инструкции и результаты аттестации.</p>
    </div>
    {error && <div role="alert" className="rounded border border-destructive p-3 text-destructive">{error} <Button variant="outline" size="sm" onClick={refresh}>Повторить загрузку</Button></div>}
    {feedback && <p role="status" className="rounded border p-3">{feedback}</p>}
    {!data && !error && <p role="status">Загрузка обучения…</p>}
    {data && <>
      <section className="space-y-3">
        <h2 className="text-lg font-semibold">Моё обучение</h2>
        {!data.assignments.length && <p className="text-muted-foreground">Пока нет назначенных программ.</p>}
        {data.assignments.map(assignment => <Card key={assignment.id}>
          <CardHeader><CardTitle>{assignment.title} · редакция {assignment.version}</CardTitle></CardHeader>
          <CardContent className="space-y-3">
            {assignment.retiredAt && <div className="rounded border p-3"><p>Редакция отменена: {assignment.retiredReason}. Прежние результаты сохранены.</p>{assignment.retirementAcknowledgedAt?<p>Отмена подтверждена</p>:<Button disabled={busy} onClick={()=>action({action:"acknowledge-retirement",id:assignment.id})}>Подтвердить отмену редакции</Button>}</div>}
            <p className="text-sm">Материалы: {assignment.acknowledged.length} из {assignment.materials.length} · {assignment.progress}% · срок {new Date(assignment.dueAt).toLocaleDateString("ru-RU")}</p>
            <progress className="w-full accent-primary" value={assignment.progress} max={100} aria-label="Прогресс ознакомления" />
            <p className="text-sm">{assignment.completedAt ? "Аттестация пройдена" : assignment.retiredAt ? "Аттестация отменена" : new Date(assignment.dueAt) < new Date() ? "Обучение просрочено" : assignment.attempts.some(a => a.passed === false) ? "Тестирование не пройдено" : assignment.progress === 100 ? "Ожидает тестирования" : assignment.progress > 0 ? "Обучается" : "Ожидает начала"} · Попытки {assignment.attempts.filter(a => a.submittedAt).length} из {assignment.maxAttempts}</p>
            {assignment.materials.map(material => <details className="rounded border p-3" key={material.id}>
              <summary className="cursor-pointer font-medium">{material.title} {assignment.acknowledged.includes(material.id) ? "✓" : ""}</summary>
              <div className="mt-4"><MaterialContent material={material} /></div>
              <Button className="mt-3" variant="outline" disabled={busy || Boolean(assignment.retiredAt) || assignment.acknowledged.includes(material.id)}
                onClick={() => action({ action: "acknowledge", id: assignment.id, materialId: material.id })}>Подтвердить ознакомление</Button>
            </details>)}
            {assignment.attempts.filter(a => a.submittedAt).map(attempt => <p className="text-sm" key={attempt.id}>Попытка {attempt.number}: {attempt.score}% — {attempt.passed ? "сдано" : "не сдано"}</p>)}
            {!assignment.roleAllowed && <p className="text-sm text-muted-foreground">Материалы недоступны для текущей роли. История сохранена.</p>}
            {assignment.roleAllowed && !assignment.retiredAt && !assignment.completedAt && <Button disabled={busy || assignment.progress !== 100 || Boolean(active)}
              onClick={() => action({ action: "start", id: assignment.id }, attempt => setActive({ assignmentId: assignment.id, attempt }))}>
              {assignment.attempts.some(a => !a.submittedAt) ? "Продолжить тест" : "Начать тест"}
            </Button>}
            {!assignment.retiredAt && active?.assignmentId === assignment.id && <div className="space-y-4 rounded-lg border p-4">
              <h3 className="font-semibold">Попытка {active.attempt.number}</h3>
              {active.attempt.questions.map(question => <fieldset key={question.id} className="space-y-2 border-b pb-3">
                <legend className="font-medium mb-2">{question.prompt}</legend>
                {question.type === "ordering" ? (() => {
                  const order = active.attempt.answers[question.id] ?? []
                  return <div className="space-y-2">
                    {order.map((index, position) => <div key={index} className="flex flex-wrap items-center gap-2">
                      <span>{position + 1}. {question.options[index]}</span>
                      {[-1, 1].map(delta => <Button key={delta} variant="outline" size="sm" disabled={busy || position + delta < 0 || position + delta >= order.length}
                        onClick={() => { const next = [...order]; [next[position], next[position + delta]] = [next[position + delta], next[position]]; void changeSequence(question.id, next) }}>{delta === -1 ? "Вверх" : "Вниз"}</Button>)}
                      <Button variant="outline" size="sm" disabled={busy} onClick={() => changeSequence(question.id, order.filter(v => v !== index))}>Убрать</Button>
                    </div>)}
                    {question.options.map((option, index) => !order.includes(index) && <Button key={index} variant="outline" size="sm" disabled={busy} onClick={() => changeSequence(question.id, [...order, index])}>{option}</Button>)}
                  </div>
                })() : question.type === "matching" ? question.options.map((option, index) => {
                  const matches = active.attempt.answers[question.id] ?? []
                  return <label key={index} className="flex flex-wrap gap-2 items-center text-sm">{option}
                    <select className="max-w-full rounded border bg-background p-2" disabled={busy} value={matches[index] ?? -1}
                      onChange={event => { const next = question.options.map((_, i) => matches[i] ?? -1); next[index] = Number(event.target.value); void changeSequence(question.id, next) }}>
                      <option value={-1}>Выберите соответствие</option>
                      {question.right?.map((right, i) => <option key={i} value={i} disabled={matches.some((v, j) => j !== index && v === i)}>{right}</option>)}
                    </select>
                  </label>
                }) : question.options.map((option, index) => <label key={index} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1 accent-primary" checked={active.attempt.answers[question.id]?.includes(index) ?? false}
                    disabled={busy} onChange={event => changeAnswer(question.id, index, event.target.checked)} />{option}
                </label>)}
              </fieldset>)}
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => action({ action: "submit", id: assignment.id, attemptId: active.attempt.id, answers: active.attempt.answers },
                  result => { setActive(undefined); setFeedback(result.passed ? "Тест сдан. Задача завершена." : "Тест не сдан. Результат " + result.score + "%. " + (result.incorrect?.map((q: { explanation?: string; materialId: string }) => q.explanation || "Повторите материал " + q.materialId).join(" ") ?? "")) })}>Сдать тест</Button>
                <Button variant="outline" disabled={busy} onClick={() => action({ action: "save", id: assignment.id, attemptId: active.attempt.id, answers: active.attempt.answers }, () => setActive(undefined))}>Сохранить и выйти</Button>
              </div>
            </div>}
          </CardContent>
        </Card>)}
      </section>
      <section id="knowledge" className="space-y-3 scroll-mt-24">
        <h2 className="text-lg font-semibold">База знаний</h2>
        {programId && <a className="text-sm underline" href="/learning#knowledge">Все материалы</a>}
        <Input aria-label="Поиск по базе знаний" placeholder="Поиск по названию, содержанию и категории" value={query} onChange={event => setQuery(event.target.value)} />
        {!catalog.length && <p className="text-muted-foreground">Нет доступных материалов по запросу.</p>}
        {catalog.map(material => <Card key={material.programId + material.id}><CardContent className="pt-4">
          <details><summary className="cursor-pointer font-medium">{material.title} · редакция {material.version}</summary>
          <div className="mt-4"><MaterialContent material={material} /></div></details>
        </CardContent></Card>)}
      </section>
      {data.management && <section className="space-y-4">
        <h2 className="text-lg font-semibold">Управление обучением</h2>
        <Card><CardHeader><CardTitle>Программы и редакции</CardTitle></CardHeader><CardContent className="space-y-3">
          {data.management.programs.map(program => <div key={program.id} className="flex flex-wrap items-center justify-between gap-2 border-b pb-2">
            <span>{program.title} — v{program.version} · {program.retiredAt ? "Отменена" : program.publishedAt ? "Опубликована" : "Черновик"}{program.reminderOffsets.length > 0 && <span className="block text-sm text-muted-foreground">Напоминания: {program.reminderOffsets.map(offset => `за ${offset} мин до срока`).join(", ")}</span>}</span>
            {program.publishedAt&&!program.retiredAt&&<div><Input aria-label="Причина отмены редакции" value={retireReason[program.id]??""} onChange={e=>setRetireReason({...retireReason,[program.id]:e.target.value})}/><Button variant="outline" disabled={busy||!retireReason[program.id]?.trim()} onClick={()=>action({action:"retire",id:program.id,reason:retireReason[program.id]})}>Отменить редакцию</Button></div>}
            {!program.publishedAt && <div className="flex flex-wrap gap-2">
              <Button variant="outline" disabled={busy} onClick={() => action({ action: "preview-publication", id: program.id }, result => setPublication({ id: program.id, count: result.count }))}>Предварительный просмотр назначения</Button>
              {publication?.id === program.id && <>
                <span className="text-sm self-center">Новых задач: {publication.count}</span>
                <Button disabled={busy} onClick={() => action({ action: "publish", id: program.id, expectedCount: publication.count }, result => { setPublication(undefined); setFeedback("Опубликовано. Назначений: " + result.count) })}>Опубликовать и назначить</Button>
                <Button variant="outline" disabled={busy} onClick={() => action({ action: "publish", id: program.id }, () => setPublication(undefined))}>Только опубликовать</Button>
              </>}
            </div>}
          </div>)}
          <Button variant="outline" disabled={busy || data.management.programs.some(program => program.code === "sales-intake" && program.version === 1)} onClick={() => action({ action: "sales-draft" })}>Добавить черновик программы менеджера</Button>
          <label className="block text-sm font-medium" htmlFor="learning-draft">Импорт новой редакции программы (JSON)</label>
          <Textarea id="learning-draft" rows={8} value={draft} onChange={event => setDraft(event.target.value)} />
          <Button disabled={busy || !draft.trim()} onClick={() => {
            try { void action({ action: "create", program: JSON.parse(draft) }, () => setDraft("")) }
            catch { setError("Проверьте синтаксис JSON.") }
          }}>Сохранить черновик</Button>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Назначить обучение сотруднику</CardTitle></CardHeader><CardContent className="flex flex-wrap gap-2">
          <select aria-label="Сотрудник" className="max-w-full rounded border bg-background p-2" value={selectedUser} onChange={event => setSelectedUser(event.target.value)}>
            <option value="">Выберите сотрудника</option>
            {data.management.users.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
          </select>
          <Button disabled={!selectedUser || busy} onClick={() => action({ action: "assign", userId: selectedUser }, result => setFeedback("Создано назначений: " + result.count))}>Назначить актуальные программы</Button>
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Массовое назначение обучения</CardTitle></CardHeader><CardContent className="space-y-3">
          <p className="text-sm">До 50 сотрудников за одну атомарную операцию. Назначаются только актуальные опубликованные программы.</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" disabled={busy || data.management.users.length > 50 || !data.management.users.length} onClick={() => { setSelectedIds(data.management!.users.map(user => user.id)); setBulkPreview(undefined) }}>Выбрать всех</Button>
            <Button variant="outline" disabled={busy} onClick={() => { setSelectedIds([]); setBulkPreview(undefined) }}>Снять выбор</Button>
          </div>
          <div className="max-h-64 overflow-auto space-y-2">{data.management.users.map(user => <label key={user.id} className="flex gap-2 items-center text-sm">
            <input type="checkbox" checked={selectedIds.includes(user.id)} disabled={busy || (selectedIds.length >= 50 && !selectedIds.includes(user.id))}
              onChange={event => { setSelectedIds(ids => event.target.checked ? [...ids, user.id] : ids.filter(id => id !== user.id)); setBulkPreview(undefined) }} />{user.name}
          </label>)}</div>
          <p className="text-sm">Выбрано: {selectedIds.length}</p>
          <Button variant="outline" disabled={busy || !selectedIds.length} onClick={() => { setBulkPreview(undefined); void action({ action: "preview-bulk-assign", userIds: selectedIds }, setBulkPreview) }}>Предпросмотр назначения</Button>
          {bulkPreview && <div className="space-y-2">
            <p>Новых назначений: {bulkPreview.assigned} · Уже назначено: {bulkPreview.skipped} · Без новых: {bulkPreview.usersWithoutNew}</p>
            {bulkPreview.users.map(user => <p key={user.userId} className="text-sm">{user.name}: новых {user.assigned}, пропущено {user.skipped}</p>)}
            <Button disabled={busy} onClick={() => { setBulkPreview(undefined); void action({ action: "assign-bulk", userIds: selectedIds }, result => { setBulkPreview(undefined); setSelectedIds([]); setFeedback("Создано назначений: " + result.assigned + " · Уже назначено: " + result.skipped + " · Без новых: " + result.usersWithoutNew) }) }}>Назначить выбранным</Button>
          </div>}
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Сверка назначений и задач</CardTitle></CardHeader><CardContent className="space-y-2">
          <p className="text-sm">Только просмотр. Автоматические исправления не выполняются.</p>
          {!data.management.results.some(result => result.discrepancy) && <p>Расхождений не найдено.</p>}
          {data.management.results.filter(result => result.discrepancy).map(result => <p key={result.id} className="text-sm text-destructive">{result.user.name} · {result.program.title} · {result.taskId}: {result.discrepancy === "task_missing_or_deleted" ? "Задача отсутствует или удалена" : result.discrepancy === "completed_task_open" ? "Обучение завершено, задача не закрыта" : "Задача закрыта, обучение не завершено"}</p>)}
        </CardContent></Card>
        <Card><CardHeader><CardTitle>Результаты сотрудников</CardTitle></CardHeader><CardContent>
          <p className="mb-3 text-sm">Назначено: {data.management.results.length} · Завершено: {data.management.results.filter(result => result.completedAt).length} · Просрочено: {data.management.results.filter(result => !result.program.retiredAt && !result.completedAt && new Date(result.dueAt) < new Date()).length} · Ожидают подтверждения отмены — {data.management.results.filter(result => result.program.retiredAt && !result.retirementAcknowledgedAt).length}</p>
          <div className="overflow-auto"><table className="min-w-[570px] w-full text-sm text-left"><thead><tr className="border-b"><th className="p-2">Сотрудник</th><th className="p-2">Курс</th><th className="p-2">Материалов</th><th className="p-2">Балл</th><th className="p-2">Срок</th><th className="p-2">Статус</th></tr></thead>
          <tbody>{data.management.results.map(result => <tr key={result.id} className="border-b"><td className="p-2">{result.user.name}</td><td className="p-2">{result.program.title} · v{result.program.version}</td><td className="p-2">{result.acknowledged.length}</td><td className="p-2">{result.attempts.at(-1)?.score ?? "—"}</td><td className="p-2">{new Date(result.dueAt).toLocaleDateString("ru-RU")}</td><td className="p-2">{result.program.retiredAt ? (result.retirementAcknowledgedAt?"Отмена подтверждена":"Ожидает подтверждения отмены") : result.completedAt ? "Пройдено" : "Открыто"}</td></tr>)}</tbody></table></div>
        </CardContent></Card>
      </section>}
    </>}
  </div>
}
