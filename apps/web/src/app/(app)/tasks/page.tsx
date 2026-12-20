"use client"

import {TaskControlPanel,useEmployees,OrderFields,emptyOrder} from "@/components/tasks/task-control"
import { TaskChecklist } from "@/components/task-checklist"

import { useState, useEffect, useCallback } from "react"
import Link from "next/link"
import { RefreshCwIcon, CheckIcon, RotateCcwIcon, CalendarClockIcon, ListTodoIcon, Plus, Pencil } from "lucide-react"

import { ApiClientError, parseJson } from "@/lib/api/shared"
import {
  getTasks, createTask, updateTask, rescheduleTask, recreateTask,
  type TaskData,
} from "@/lib/api/tasks"
import { useMe } from "@/components/layout/use-me"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog"
import {
  EMPTY_TASK_SCHEDULE, TaskScheduleFields, taskSchedulePayload, taskScheduleValueFromTask,
  type TaskScheduleValue,
} from "@/components/tasks/task-schedule-fields"
import { confirmTaskConflicts, TaskConflictWarning } from "@/components/tasks/task-conflict-warning"
import {
  formatTaskDuration, taskStartIso, timeAmountToMinutes,
} from "@/lib/task-scheduling"

const STATUS_LABELS: Record<string, string> = {
  todo: "К выполнению",
  in_progress: "В работе",
  done: "Готово",
  failed: "Провалена",
  cancelled: "Отменена",
}

const STATUS_VARIANTS: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  todo: "secondary",
  in_progress: "default",
  done: "outline",
  failed: "destructive",
  cancelled: "outline",
}

function formatDate(d: string | Date): string {
  return new Date(d).toLocaleDateString("ru-RU")
}

function formatDateTime(d: string | Date): string {
  return new Date(d).toLocaleString("ru-RU", {
    day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit",
  })
}

function isOverdue(t: TaskData): boolean {
  if (!t.dueDate) return false
  if (["done", "cancelled", "failed"].includes(t.status)) return false
  return new Date(t.dueDate) < new Date()
}

export default function MyTasksPage() {
  const { me, loading: meLoading } = useMe()
  const people=useEmployees(!!me?.roleCodes?.some(role=>role==='admin'||role==='director'))
  const [order,setOrder]=useState(emptyOrder)
  const [participation, setParticipation] = useState<"all" | "mine" | "control" | "watch">("all")
  const [tasks, setTasks] = useState<TaskData[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [rescheduleId, setRescheduleId] = useState<string | null>(null)
  const [rescheduleDate, setRescheduleDate] = useState("")
  const [rescheduleReason, setRescheduleReason] = useState("")
  const [busy, setBusy] = useState(false)

  // Диалог создания/редактирования задачи.
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<TaskData | null>(null)
  const [form, setForm] = useState<{
    title: string
    description: string
    priority: string
    schedule: TaskScheduleValue
  }>({
    title: "", description: "", priority: "medium",
    schedule: {
      ...EMPTY_TASK_SCHEDULE,
      duration: { ...EMPTY_TASK_SCHEDULE.duration },
      reminders: [],
    },
  })
  const [formError, setFormError] = useState<string | null>(null)
  const [formBusy, setFormBusy] = useState(false)

  const fetchTasks = useCallback(async () => {
    if (!me?.id) return
    setLoading(true); setError(null)
    try {
      const { data } = await getTasks({ assigneeId: me.id, participating:true })
      setTasks(data)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось загрузить задачи.")
    } finally { setLoading(false) }
  }, [me?.id])

  useEffect(() => { if (!meLoading) fetchTasks() }, [fetchTasks, meLoading])

  const openCreate = () => {
    setOrder(emptyOrder)
    setEditing(null)
    setForm({
      title: "", description: "", priority: "medium",
      schedule: {
        ...EMPTY_TASK_SCHEDULE,
        duration: { ...EMPTY_TASK_SCHEDULE.duration },
        reminders: [],
      },
    })
    setFormError(null)
    setFormOpen(true)
  }

  const openEdit = (task: TaskData) => {
    setEditing(task)
    setForm({
      title: task.title,
      description: task.description ?? "",
      priority: task.priority,
      schedule: taskScheduleValueFromTask(task),
    })
    setFormError(null)
    setFormOpen(true)
  }

  const handleSaveTask = async () => {
    if (!me?.id) return
    const title = form.title.trim()
    if (!title) {
      setFormError("Укажите название задачи.")
      return
    }
    setFormBusy(true)
    setFormError(null)
    try {
      const schedule = taskSchedulePayload(form.schedule)
      if (!schedule.ok) {
        setFormError(schedule.error)
        return
      }
      const dueDate = taskStartIso(form.schedule.dueDate, form.schedule.dueTime)
      if (
        dueDate &&
        !(await confirmTaskConflicts(
          {
            start: dueDate,
            durationMinutes: schedule.durationMinutes,
            assigneeId: editing?.assigneeId ?? (order.assigneeId||me.id),
            excludeTaskId: editing?.id,
          },
          editing ? "сохранить изменения" : "создать задачу"
        ))
      ) {
        return
      }
      if (editing) {
        await updateTask(editing.id, {
          title,
          description: form.description.trim(),
          priority: form.priority,
          dueDate,
          durationMinutes: schedule.durationMinutes,
          reminderOffsets: schedule.reminderOffsets,
        })
      } else {
        await createTask({
          title,
          description: form.description.trim() || undefined,
          type: order.org?"org":"general",
          ...(order.org?{checklist:order.checklist.split("\n").map(v=>v.trim()).filter(Boolean),requiresAcceptance:order.requiresAcceptance,requiresReview:order.requiresReview,reviewerId:order.requiresReview?(order.reviewerId||me.id):undefined}:{}),
          priority: form.priority,
          dueDate: dueDate ?? undefined,
          durationMinutes: schedule.durationMinutes,
          reminderOffsets: schedule.reminderOffsets,
          assigneeId: order.assigneeId||me.id,
        })
      }
      setFormOpen(false)
      await fetchTasks()
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : "Не удалось сохранить задачу.")
    } finally {
      setFormBusy(false)
    }
  }

  const handleDone = async (id: string) => {
    setBusy(true)
    try {
      await updateTask(id, { status: "done" })
      await fetchTasks()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Ошибка")
    } finally { setBusy(false) }
  }

  const handleReschedule = async (id: string) => {
    if (!rescheduleDate) return
    setBusy(true)
    try {
      await rescheduleTask(id, {
        dueDate: new Date(rescheduleDate).toISOString(),
        failedReason: rescheduleReason || "Перенос",
        cancel: false,
      })
      setRescheduleId(null); setRescheduleDate(""); setRescheduleReason("")
      await fetchTasks()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Ошибка переноса")
    } finally { setBusy(false) }
  }

  const handleRecreate = async (id: string) => {
    const reason = prompt("Причина пересоздания (почему выезд не состоялся)?")
    if (!reason) return
    const date = prompt("Новая дата (YYYY-MM-DD)?")
    if (!date) return
    setBusy(true)
    try {
      await recreateTask(id, { dueDate: new Date(date).toISOString(), failedReason: reason })
      await fetchTasks()
    } catch (e) {
      setError(e instanceof ApiClientError ? e.message : "Ошибка пересоздания")
    } finally { setBusy(false) }
  }

  if (meLoading || loading) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <div className="flex justify-center py-12">
          <RefreshCwIcon className="size-6 animate-spin text-muted-foreground" />
          <span className="ml-2 text-muted-foreground">Загрузка...</span>
        </div>
      </div>
    )
  }

  if (error) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <Card>
          <CardContent className="pt-6">
            <div className="flex flex-col items-center gap-3 py-8">
              <p className="text-destructive">{error}</p>
              <Button variant="outline" onClick={fetchTasks}>
                <RefreshCwIcon className="size-4" /><span className="ml-1.5">Повторить</span>
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  const buckets = {
    all: tasks,
    mine: tasks.filter(t => t.assigneeId === me?.id || t.permissions?.executor),
    control: tasks.filter(t => t.control && (t.control.reviewerId === me?.id || t.createdBy === me?.id)),
    watch: tasks.filter(t => t.permissions?.watching),
  }
  const active = buckets[participation].filter(t => !["done", "cancelled"].includes(t.status))
  const done = buckets[participation].filter(t => t.status === "done")

  return (
    <div className="container mx-auto min-w-0 p-3 sm:p-6 space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0"><p className="text-xs font-semibold tracking-[.18em] text-primary">РАБОЧЕЕ ПРОСТРАНСТВО</p><h1 className="signature-heading mt-2 flex items-center gap-2 text-3xl sm:text-4xl"><ListTodoIcon className="size-6" /> Мои задачи
        </h1></div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">{active.length} активных</Badge>
          <Button size="sm" onClick={openCreate}>
            <Plus className="size-4" />
            <span className="ml-1">Новая задача</span>
          </Button>
        </div>
      </div>

      <div className="flex flex-wrap gap-2" role="group" aria-label="Участие в задачах">
        {([["all", "Все"], ["mine", "Исполняю"], ["control", "Контролирую"], ["watch", "Наблюдаю"]] as const).map(([key, title]) =>
          <Button key={key} aria-pressed={participation === key} variant={participation === key ? "default" : "outline"}
            onClick={() => setParticipation(key)}>{title} · {buckets[key].filter(t => !["done", "cancelled"].includes(t.status)).length}</Button>)}
      </div>

      {/* Активные задачи */}
      <Card>
        <CardContent className="p-0">
          <div className="max-w-full overflow-x-auto" role="region" aria-label="Таблица задач" tabIndex={0}><table className="w-full min-w-[640px] text-sm tabular-nums">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="bg-muted/40 p-3 font-medium">Задача</th>
                <th className="bg-muted/40 p-3 font-medium">Тип</th>
                <th className="bg-muted/40 p-3 font-medium">Статус</th>
                <th className="bg-muted/40 p-3 font-medium">Дедлайн</th>
                <th className="bg-muted/40 p-3 font-medium text-right">Действия</th>
              </tr>
            </thead>
            <tbody>
              {active.length === 0 && (
                <tr><td colSpan={5} className="p-6 text-center text-muted-foreground">Нет активных задач</td></tr>
              )}
              {active.map((t) => {
                const overdue = isOverdue(t)
                return (
                  <tr key={t.id} id={`task-${t.id}`} className="scroll-mt-24 border-b last:border-0 hover:bg-muted/30">
                    <td className="p-3">
                      <div className="font-medium">{t.title}</div>
                      <TaskChecklist task={t} readOnly={t.permissions?.readOnly||!!t.control&&(!t.permissions?.executor||!['working','returned'].includes(t.control.phase))}/>
                      <TaskControlPanel task={t} people={people} refresh={fetchTasks}/>
                      {t.type==="org"&&t.description&&<p className="text-xs">{t.description}</p>}
                      {t.projectId && (
                        <Link href={`/projects/${t.projectId}`} className="text-xs text-muted-foreground hover:underline">
                          проект
                        </Link>
                      )}
                      {t.parentTaskId && (
                        <span className="text-xs text-muted-foreground ml-2">↻ перенос</span>
                      )}
                    </td>
                    <td className="p-3"><Badge variant={t.type === "org" ? "default" : "outline"}>{typeLabel(t.type)}</Badge></td>
                    <td className="p-3"><Badge variant={STATUS_VARIANTS[t.status]}>{STATUS_LABELS[t.status] ?? t.status}</Badge></td>
                    <td className="p-3">
                      {t.dueDate ? (
                        <span className={overdue ? "text-destructive font-medium" : ""}>
                          {formatDateTime(t.dueDate)}
                          {t.durationMinutes != null && (
                            <span className="block text-xs font-normal text-muted-foreground">
                              {formatTaskDuration(t.durationMinutes)}
                            </span>
                          )}
                          {overdue && " ⚠ просрочена"}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                    <td className="p-3 text-right">
                      <div className="flex justify-end gap-1">
                        {t.permissions?.readOnly?null:t.id.startsWith("learning:") ? <Link className="underline text-primary" href="/learning">Начать обучение</Link> : <>
                        {!t.control&&<Button variant="ghost" size="sm" disabled={busy || formBusy} onClick={() => openEdit(t)}>
                          <Pencil className="size-3.5" /> Изменить
                        </Button>}
                        {!t.control&&t.status !== "done" && (
                          <Button variant="ghost" size="sm" disabled={busy} onClick={() => handleDone(t.id)}>
                            <CheckIcon className="size-3.5" /> Готово
                          </Button>
                        )}
                        {t.control?.phase!=="review"&&(rescheduleId === t.id ? (
                          <div className="flex items-center gap-1">
                            <Input
                              type="date" value={rescheduleDate.slice(0, 10)}
                              onChange={(e) => setRescheduleDate(e.target.value)}
                              className="h-7 w-32 text-xs"
                            />
                            <Button variant="outline" size="sm" disabled={busy} onClick={() => handleReschedule(t.id)}>
                              OK
                            </Button>
                            <Button variant="ghost" size="sm" onClick={() => setRescheduleId(null)}>×</Button>
                          </div>
                        ) : (
                          <Button variant="ghost" size="sm" disabled={busy} onClick={() => { setRescheduleId(t.id); setRescheduleReason("") }}>
                            <CalendarClockIcon className="size-3.5" /> Перенести
                          </Button>
                        ))}
                        {!t.control&&!t.observers?.length&&<Button variant="ghost" size="sm" disabled={busy} onClick={() => handleRecreate(t.id)}>
                          <RotateCcwIcon className="size-3.5" /> Пересоздать
                        </Button>}
                        </>}
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table></div>
        </CardContent>
      </Card>

      {/* Выполненные (свёрнуто) */}
      {done.length > 0 && (
        <Card>
          <CardContent className="pt-6">
            <h3 className="font-medium mb-3 text-muted-foreground">Выполненные ({done.length})</h3>
            <div className="space-y-1">
              {done.slice(0, 10).map((t) => (
                <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
                  <div><span className="line-through">{t.title}</span><TaskChecklist task={t} readOnly={t.permissions?.readOnly||!!t.control&&(!t.permissions?.executor||!['working','returned'].includes(t.control.phase))}/>
                      <TaskControlPanel task={t} people={people} refresh={fetchTasks}/></div>
                  <span>{t.completedAt ? formatDate(t.completedAt) : ""}</span>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      <Dialog open={formOpen} onOpenChange={(open) => { if (!formBusy) setFormOpen(open) }}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle>{editing ? "Редактировать задачу" : "Новая задача"}</DialogTitle>
            <DialogDescription>
              Время начала, продолжительность и напоминания попадут в Google Календарь,
              если он подключён у исполнителя.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="my-task-title">Название *</Label>
              <Input
                id="my-task-title"
                placeholder="Например, созвон с клиентом"
                value={form.title}
                onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="my-task-description">Описание</Label>
              <Textarea
                id="my-task-description"
                rows={2}
                placeholder="Детали задачи..."
                value={form.description}
                onChange={(e) => setForm((prev) => ({ ...prev, description: e.target.value }))}
              />
            </div>

            {!editing&&<OrderFields value={order} onChange={setOrder} people={people} me={me?.id??""}/>}
            <TaskScheduleFields
              idPrefix="my-task"
              value={form.schedule}
              onChange={(patch) =>
                setForm((prev) => ({ ...prev, schedule: { ...prev.schedule, ...patch } }))
              }
            />

            <div className="space-y-1.5">
              <Label htmlFor="my-task-priority">Приоритет</Label>
              <select
                id="my-task-priority"
                className="h-9 w-full rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
                value={form.priority}
                onChange={(e) => setForm((prev) => ({ ...prev, priority: e.target.value }))}
              >
                <option value="low">Низкий</option>
                <option value="medium">Средний</option>
                <option value="high">Высокий</option>
              </select>
            </div>

            <TaskConflictWarning
              start={taskStartIso(form.schedule.dueDate, form.schedule.dueTime)}
              durationMinutes={timeAmountToMinutes(form.schedule.duration.amount, form.schedule.duration.unit) ?? 0}
              assigneeId={editing?.assigneeId ?? (order.assigneeId||me?.id||undefined)}
              excludeTaskId={editing?.id}
            />

            {formError && <p className="text-sm text-destructive">{formError}</p>}
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setFormOpen(false)} disabled={formBusy}>
              Отмена
            </Button>
            <Button onClick={handleSaveTask} disabled={formBusy || !form.title.trim()}>
              {formBusy ? "Сохранение..." : editing ? "Сохранить" : "Создать задачу"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function typeLabel(type: string): string {
  const labels: Record<string, string> = {
    measurement_1: "Замер #1",
    measurement_2: "Замер #2",
    installation: "Монтаж",
    general: "Общая",
    client: "Клиентская",
    org: "Орг-задача",
  }
  return labels[type] ?? type
}
