"use client"

import { useState } from "react"
import { Ruler, Loader2, CheckCircle2 } from "lucide-react"
import { createTask, ApiClientError } from "@/lib/api/tasks"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { EntitySearchSelect } from "@/components/ui/entity-search-select"
import {
  EMPTY_TASK_SCHEDULE,
  TaskScheduleFields,
  taskSchedulePayload,
  type TaskScheduleValue,
} from "@/components/tasks/task-schedule-fields"
import { confirmTaskConflicts, TaskConflictWarning } from "@/components/tasks/task-conflict-warning"
import { taskStartIso, timeAmountToMinutes } from "@/lib/task-scheduling"

interface Props {
  projectId: string
  projectName: string
  contactId?: string | null
  /** "measurement_1" or "measurement_2" */
  measurementType: "measurement_1" | "measurement_2"
}

const LABELS: Record<Props["measurementType"], { title: string; desc: string }> = {
  measurement_1: {
    title: "Замер #1 (предварительный)",
    desc: "Выезд менеджера-дизайнера на объект для снятия размеров и фото. Бесплатный.",
  },
  measurement_2: {
    title: "Замер #2 (полный)",
    desc: "Выезд технолога + монтажника на объект для детального замера и расчёта выпилов. Бесплатный.",
  },
}

function emptyMeasurementSchedule(): TaskScheduleValue {
  return {
    ...EMPTY_TASK_SCHEDULE,
    duration: { ...EMPTY_TASK_SCHEDULE.duration },
    reminders: [],
  }
}

export function CreateMeasurementTask({ projectId, projectName, contactId, measurementType }: Props) {
  const [open, setOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState(false)
  const [description, setDescription] = useState("")
  const [schedule, setSchedule] = useState<TaskScheduleValue>(emptyMeasurementSchedule)
  const [assigneeId, setAssigneeId] = useState<string>("")

  const info = LABELS[measurementType]

  const handleCreate = async () => {
    setSaving(true)
    setError(null)
    try {
      const scheduleResult = taskSchedulePayload(schedule)
      if (!scheduleResult.ok) {
        setError(scheduleResult.error)
        return
      }
      const start = taskStartIso(schedule.dueDate, schedule.dueTime)
      if (
        start &&
        !(await confirmTaskConflicts({
          start,
          durationMinutes: scheduleResult.durationMinutes,
          assigneeId: assigneeId || undefined,
          projectId,
        }))
      ) {
        return
      }
      await createTask({
        title: `${info.title} — ${projectName}`,
        description: description || `Выезд на объект по проекту «${projectName}». ${info.desc}`,
        type: measurementType,
        priority: "high",
        dueDate: start ?? undefined,
        durationMinutes: scheduleResult.durationMinutes,
        reminderOffsets: scheduleResult.reminderOffsets,
        projectId,
        contactId: contactId ?? undefined,
        assigneeId: assigneeId || undefined,
        createdBy: "system",
      })
      setSuccess(true)
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Не удалось создать задачу")
    } finally {
      setSaving(false)
    }
  }

  const handleClose = (open: boolean) => {
    if (!open) {
      setSuccess(false)
      setError(null)
      setDescription("")
      setSchedule(emptyMeasurementSchedule())
      setAssigneeId("")
    }
    setOpen(open)
  }

  const icon = measurementType === "measurement_1" ? (
    <Ruler className="size-4" />
  ) : (
    <Ruler className="size-4" />
  )

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setOpen(true)}>
        {icon}
        <span className="ml-1.5">
          {measurementType === "measurement_1" ? "Замер #1" : "Замер #2"}
        </span>
      </Button>

      <Dialog open={open} onOpenChange={handleClose}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-[560px]">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              {icon}
              {info.title}
            </DialogTitle>
            <DialogDescription>{info.desc}</DialogDescription>
          </DialogHeader>

          {success ? (
            <div className="flex flex-col items-center gap-3 py-6">
              <CheckCircle2 className="size-10 text-green-600" />
              <p className="text-sm text-muted-foreground">
                Задача «{info.title}» создана для проекта «{projectName}».
              </p>
              <Button onClick={() => handleClose(false)}>Готово</Button>
            </div>
          ) : (
            <div className="space-y-4 py-2">
              <div className="space-y-1.5">
                <Label>Проект</Label>
                <Input value={projectName} disabled />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="meas-desc">Описание (необязательно)</Label>
                <Textarea
                  id="meas-desc"
                  placeholder={`Детали выезда по проекту «${projectName}»...`}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                />
              </div>

              <TaskScheduleFields
                idPrefix="meas-task"
                value={schedule}
                onChange={(patch) => setSchedule((prev) => ({ ...prev, ...patch }))}
              />

              <div className="space-y-1.5">
                <Label htmlFor="meas-assignee">Исполнитель</Label>
                <EntitySearchSelect
                  id="meas-assignee"
                  type="user"
                  value={assigneeId || null}
                  onValueChange={(value) => setAssigneeId(value ?? "")}
                  placeholder="Выберите исполнителя"
                />
              </div>

              <TaskConflictWarning
                start={taskStartIso(schedule.dueDate, schedule.dueTime)}
                durationMinutes={timeAmountToMinutes(schedule.duration.amount, schedule.duration.unit) ?? 0}
                assigneeId={assigneeId || undefined}
                projectId={projectId}
              />

              {error && <p className="text-sm text-destructive">{error}</p>}
            </div>
          )}

          {!success && (
            <DialogFooter>
              <Button variant="outline" onClick={() => handleClose(false)}>
                Отмена
              </Button>
              <Button onClick={handleCreate} disabled={saving}>
                {saving ? (
                  <>
                    <Loader2 className="size-4 animate-spin" />
                    <span className="ml-1.5">Создание...</span>
                  </>
                ) : (
                  "Создать задачу"
                )}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}
