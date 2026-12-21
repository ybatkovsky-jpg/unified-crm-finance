'use client'

import { Button } from '@/components/ui/button'

type Allocation = { id: string; taskId: string; scheduledAt: string; plannedMinutes: number }

export function WeekAllocation({
  item,
  planId,
  busy,
  act,
}: {
  item: Allocation
  planId: string
  busy: boolean
  act: (body: object) => Promise<void>
}) {
  return (
    <details className="my-2">
      <summary className="cursor-pointer text-sm text-primary">Изменить время в плане</summary>
      <form
        className="mt-2 flex flex-wrap items-end gap-3"
        onSubmit={(e) => {
          e.preventDefault()
          const data = new FormData(e.currentTarget)
          void act({
            action: 'reschedule',
            planId,
            itemId: item.id,
            taskId: item.taskId,
            previousStart: item.scheduledAt,
            previousMinutes: item.plannedMinutes,
            scheduledAt: new Date(data.get('start') + 'Z').toISOString(),
            plannedMinutes: Number(data.get('minutes')),
          })
        }}
      >
        <label className="grid gap-1 text-sm">
          Начало по UTC
          <input
            required
            className="rounded border p-2"
            name="start"
            type="datetime-local"
            defaultValue={item.scheduledAt.slice(0, 16)}
          />
        </label>
        <label className="grid gap-1 text-sm">
          Минуты
          <input
            required
            className="w-24 rounded border p-2"
            name="minutes"
            type="number"
            min={1}
            max={10080}
            defaultValue={item.plannedMinutes}
          />
        </label>
        <Button type="submit" disabled={busy}>
          Сохранить в плане
        </Button>
        <p className="w-full text-sm text-muted-foreground">
          После ручной правки повторный импорт пропустит эту строку. Срок задачи не изменится.
        </p>
      </form>
    </details>
  )
}
