"use client"

/**
 * Поля планирования задачи: дата/время начала, продолжительность и напоминания.
 * Продолжительность и каждое напоминание задаются вручную: количество + единица
 * (минуты, часы, дни, недели, месяцы, годы). Используются в формах задач.
 */

import { BellRing, Clock3, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  MAX_TASK_REMINDERS,
  TASK_DURATION_MAX_MINUTES,
  TASK_DURATION_MIN_MINUTES,
  TASK_TIME_UNIT_OPTIONS,
  formatTaskDuration,
  isValidTaskDurationMinutes,
  isValidTaskReminderOffset,
  splitMinutesToTimeAmount,
  timeAmountToMinutes,
  toLocalDateInput,
  toLocalTimeInput,
  type TaskTimeAmountDraft,
  type TaskTimeUnit,
} from "@/lib/task-scheduling"

export interface TaskScheduleReminderDraft extends TaskTimeAmountDraft {
  id: string
}

export interface TaskScheduleValue {
  dueDate: string
  dueTime: string
  duration: TaskTimeAmountDraft
  reminders: TaskScheduleReminderDraft[]
}

interface TaskScheduleFieldsProps {
  value: TaskScheduleValue
  onChange: (patch: Partial<TaskScheduleValue>) => void
  idPrefix: string
}

export const EMPTY_TASK_SCHEDULE: TaskScheduleValue = {
  dueDate: "",
  dueTime: "",
  duration: { amount: "30", unit: "minutes" },
  reminders: [],
}

let reminderSequence = 0

function createReminderDraft(): TaskScheduleReminderDraft {
  reminderSequence += 1
  return {
    id: `reminder-${Date.now()}-${reminderSequence}`,
    amount: "",
    unit: "minutes",
  }
}

/** Преобразует сохранённую задачу в черновик полей планирования для редактирования. */
export function taskScheduleValueFromTask(task: {
  dueDate?: string | Date | null
  durationMinutes?: number | null
  reminderOffsets?: readonly number[] | null
}): TaskScheduleValue {
  return {
    dueDate: toLocalDateInput(task.dueDate),
    dueTime: toLocalTimeInput(task.dueDate),
    duration: splitMinutesToTimeAmount(task.durationMinutes ?? 30),
    reminders: (task.reminderOffsets ?? []).map((minutes, index) => ({
      id: `initial-${index}-${minutes}`,
      ...splitMinutesToTimeAmount(minutes),
    })),
  }
}

export type TaskSchedulePayloadResult =
  | { ok: true; durationMinutes: number; reminderOffsets: number[] }
  | { ok: false; error: string }

/** Проверяет черновик и превращает количество+единицы в минуты для API. */
export function taskSchedulePayload(value: TaskScheduleValue): TaskSchedulePayloadResult {
  const durationMinutes = timeAmountToMinutes(value.duration.amount, value.duration.unit)
  if (durationMinutes === null || !isValidTaskDurationMinutes(durationMinutes)) {
    return {
      ok: false,
      error: `Укажите продолжительность задачи: от ${TASK_DURATION_MIN_MINUTES} минуты до ${TASK_DURATION_MAX_MINUTES} минут.`,
    }
  }
  if (value.reminders.length > MAX_TASK_REMINDERS) {
    return { ok: false, error: `Можно добавить не более ${MAX_TASK_REMINDERS} напоминаний.` }
  }

  const reminderOffsets: number[] = []
  for (const reminder of value.reminders) {
    const minutes = timeAmountToMinutes(reminder.amount, reminder.unit)
    if (minutes === null || !isValidTaskReminderOffset(minutes)) {
      return {
        ok: false,
        error: "Укажите количество для каждого напоминания или удалите пустую строку.",
      }
    }
    reminderOffsets.push(minutes)
  }
  if (new Set(reminderOffsets).size !== reminderOffsets.length) {
    return { ok: false, error: "Напоминания не должны повторяться." }
  }

  return { ok: true, durationMinutes, reminderOffsets }
}

const selectClassName =
  "h-9 min-w-0 flex-1 rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"

export function TaskScheduleFields({ value, onChange, idPrefix }: TaskScheduleFieldsProps) {
  const durationMinutes = timeAmountToMinutes(value.duration.amount, value.duration.unit)
  const durationPreview =
    durationMinutes !== null && isValidTaskDurationMinutes(durationMinutes)
      ? formatTaskDuration(durationMinutes)
      : null

  const updateReminder = (id: string, patch: Partial<TaskScheduleReminderDraft>) => {
    onChange({
      reminders: value.reminders.map((reminder) =>
        reminder.id === id ? { ...reminder, ...patch } : reminder
      ),
    })
  }

  const removeReminder = (id: string) => {
    onChange({ reminders: value.reminders.filter((reminder) => reminder.id !== id) })
  }

  return (
    <div className="space-y-3">
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-due-date`}>Дата начала</Label>
          <Input
            id={`${idPrefix}-due-date`}
            type="date"
            value={value.dueDate}
            onChange={(e) => onChange({ dueDate: e.target.value })}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-due-time`}>Время начала</Label>
          <Input
            id={`${idPrefix}-due-time`}
            type="time"
            value={value.dueTime}
            onChange={(e) => onChange({ dueTime: e.target.value })}
          />
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        Время начала — это время события в Google Календаре. Если время не указано, используется 23:59.
      </p>

      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-duration-amount`} className="flex items-center gap-1.5">
          <Clock3 className="size-3.5" />
          Продолжительность
        </Label>
        <div className="flex min-w-0 items-center gap-2">
          <Input
            id={`${idPrefix}-duration-amount`}
            type="number"
            min={0}
            step="any"
            inputMode="decimal"
            placeholder="30"
            className="w-24 sm:w-28"
            value={value.duration.amount}
            onChange={(e) => onChange({ duration: { ...value.duration, amount: e.target.value } })}
          />
          <select
            aria-label="Единица продолжительности"
            className={selectClassName}
            value={value.duration.unit}
            onChange={(e) =>
              onChange({
                duration: { ...value.duration, unit: e.target.value as TaskTimeUnit },
              })
            }
          >
            {TASK_TIME_UNIT_OPTIONS.map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        {durationPreview && (
          <p className="text-xs text-muted-foreground">Итого: {durationPreview}</p>
        )}
        <p className="text-xs text-muted-foreground">
          Введите количество и выберите единицу: минуты, часы, дни, недели, месяцы или годы.
          1 месяц = 30 дней, 1 год = 365 дней.
        </p>
      </div>

      <fieldset className="space-y-2">
        <legend className="flex items-center gap-1.5 text-sm font-medium">
          <BellRing className="size-3.5" />
          Напоминания
        </legend>
        <p className="text-xs text-muted-foreground">
          Укажите, за сколько до начала напомнить. Можно добавить несколько напоминаний (до{" "}
          {MAX_TASK_REMINDERS}).
        </p>

        {value.reminders.length === 0 ? (
          <p className="text-xs text-muted-foreground">Напоминаний пока нет.</p>
        ) : (
          <div className="space-y-2">
            {value.reminders.map((reminder, index) => (
              <div key={reminder.id} className="flex min-w-0 items-center gap-2">
                <Input
                  type="number"
                  min={0}
                  step="any"
                  inputMode="decimal"
                  placeholder="30"
                  aria-label={`Количество для напоминания ${index + 1}`}
                  className="w-24 sm:w-28"
                  value={reminder.amount}
                  onChange={(e) => updateReminder(reminder.id, { amount: e.target.value })}
                />
                <select
                  aria-label={`Единица для напоминания ${index + 1}`}
                  className={selectClassName}
                  value={reminder.unit}
                  onChange={(e) =>
                    updateReminder(reminder.id, { unit: e.target.value as TaskTimeUnit })
                  }
                >
                  {TASK_TIME_UNIT_OPTIONS.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="size-8 shrink-0"
                  onClick={() => removeReminder(reminder.id)}
                  aria-label={`Удалить напоминание ${index + 1}`}
                  title="Удалить напоминание"
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={value.reminders.length >= MAX_TASK_REMINDERS}
            onClick={() =>
              onChange({ reminders: [...value.reminders, createReminderDraft()] })
            }
          >
            <Plus className="size-3.5" />
            <span className="ml-1">Добавить напоминание</span>
          </Button>
          <span className="text-xs text-muted-foreground">
            {value.reminders.length} из {MAX_TASK_REMINDERS}
          </span>
        </div>
        <p className="text-xs text-muted-foreground">
          Напоминания приходят в CRM и добавляются в событие Google Календаря исполнителя.
          Google поддерживает напоминания не ранее чем за 4 недели до начала: более ранние
          напоминания придут только в CRM.
        </p>
      </fieldset>
    </div>
  )
}
