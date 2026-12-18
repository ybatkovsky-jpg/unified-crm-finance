"use client"

/**
 * Поля планирования задачи: дата/время начала, продолжительность и напоминания.
 * Используются в формах создания/редактирования задач на разных страницах.
 */

import { BellRing, Clock3 } from "lucide-react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  MAX_TASK_REMINDERS,
  TASK_DURATION_OPTIONS,
  TASK_REMINDER_OPTIONS,
  formatTaskDuration,
} from "@/lib/task-scheduling"

export interface TaskScheduleValue {
  dueDate: string
  dueTime: string
  durationMinutes: number
  reminderOffsets: number[]
}

interface TaskScheduleFieldsProps {
  value: TaskScheduleValue
  onChange: (patch: Partial<TaskScheduleValue>) => void
  idPrefix: string
}

export const EMPTY_TASK_SCHEDULE: TaskScheduleValue = {
  dueDate: "",
  dueTime: "",
  durationMinutes: 30,
  reminderOffsets: [],
}

export function TaskScheduleFields({ value, onChange, idPrefix }: TaskScheduleFieldsProps) {
  const durationOptions = TASK_DURATION_OPTIONS.some(
    (option) => option.minutes === value.durationMinutes
  )
    ? TASK_DURATION_OPTIONS
    : [
        ...TASK_DURATION_OPTIONS,
        { minutes: value.durationMinutes, label: formatTaskDuration(value.durationMinutes) },
      ].sort((a, b) => a.minutes - b.minutes)

  const toggleReminder = (minutes: number) => {
    if (value.reminderOffsets.includes(minutes)) {
      onChange({ reminderOffsets: value.reminderOffsets.filter((item) => item !== minutes) })
      return
    }
    if (value.reminderOffsets.length >= MAX_TASK_REMINDERS) return
    onChange({ reminderOffsets: [...value.reminderOffsets, minutes] })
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
        <Label htmlFor={`${idPrefix}-duration`} className="flex items-center gap-1.5">
          <Clock3 className="size-3.5" />
          Продолжительность
        </Label>
        <select
          id={`${idPrefix}-duration`}
          className="h-9 w-full min-w-0 rounded-lg border border-input bg-card px-3 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring"
          value={String(value.durationMinutes)}
          onChange={(e) => onChange({ durationMinutes: Number(e.target.value) })}
        >
          {durationOptions.map((option) => (
            <option key={option.minutes} value={option.minutes}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      <fieldset className="space-y-1.5">
        <legend className="flex items-center gap-1.5 text-sm font-medium">
          <BellRing className="size-3.5" />
          Напоминания
        </legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {TASK_REMINDER_OPTIONS.map((option) => {
            const checked = value.reminderOffsets.includes(option.minutes)
            const disabled = !checked && value.reminderOffsets.length >= MAX_TASK_REMINDERS
            return (
              <label
                key={option.minutes}
                className={`flex items-center gap-1.5 text-sm ${disabled ? "opacity-50" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={disabled}
                  onChange={() => toggleReminder(option.minutes)}
                />
                {option.label}
              </label>
            )
          })}
        </div>
        <p className="text-xs text-muted-foreground">
          Напоминания придут в CRM и в Google Календарь исполнителя (если он подключён).
          Можно выбрать до {MAX_TASK_REMINDERS} напоминаний; отметьте несколько, чтобы получать каждое.
        </p>
      </fieldset>
    </div>
  )
}
