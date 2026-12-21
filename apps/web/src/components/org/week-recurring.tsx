'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'

type Occurrence = { key: string; title: string; scheduledAt: string; minutes: number; problem: string | null }

export function WeekRecurring({
  planId,
  busy,
  setBusy,
  refresh,
}: {
  planId: string
  busy: boolean
  setBusy: (value: boolean) => void
  refresh: () => Promise<void>
}) {
  const [rows, setRows] = useState<Occurrence[]>()
  const [selection, select] = useState<string[]>([])
  const [message, report] = useState('')
  const [error, fail] = useState('')
  async function request(save: boolean) {
    setBusy(true)
    fail('')
    report('')
    try {
      const response = await fetch('/api/org/week-plans', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          save ? { action: 'addRecurring', planId, selection } : { action: 'forecastRecurring', planId },
        ),
      })
      const data = await response.json()
      if (!response.ok) throw Error(data.message || 'Не удалось получить повторения')
      select([])
      if (save) {
        report('Добавлено в план — ' + data.added)
        setRows(undefined)
        await refresh()
      } else setRows(data.occurrences)
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Не удалось обновить план')
    } finally {
      setBusy(false)
    }
  }
  const eligible = rows?.filter((r) => !r.problem) ?? []
  return (
    <section className="space-y-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-semibold">Регулярные задачи</h2>
        <Button variant="outline" disabled={busy} onClick={() => void request(false)}>
          {rows ? 'Обновить повторения' : 'Показать повторения недели'}
        </Button>
      </div>
      {rows && !rows.length && <p>Нет доступных повторений для добавления.</p>}
      {rows && rows.length > 0 && (
        <>
          <p className="text-sm text-muted-foreground">
            Выберите даты. Новые задачи появятся только после добавления. Если длительность не задана, в план
            войдёт 60 минут.
          </p>
          <div className="max-h-80 overflow-y-auto divide-y">
            {rows.map((r) => (
              <label key={r.key} className="flex items-start gap-3 py-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={selection.includes(r.key)}
                  disabled={busy || !!r.problem || (selection.length >= 100 && !selection.includes(r.key))}
                  onChange={(e) =>
                    select(e.target.checked ? [...selection, r.key] : selection.filter((k) => k !== r.key))
                  }
                />
                <span>
                  {r.title} ·{' '}
                  {new Date(r.scheduledAt).toLocaleString('ru-RU', {
                    timeZone: 'UTC',
                    dateStyle: 'short',
                    timeStyle: 'short',
                  })}{' '}
                  UTC · {r.minutes} мин
                  {r.problem && <strong className="block text-destructive">{r.problem}</strong>}
                </span>
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="outline"
              disabled={busy || !eligible.length}
              onClick={() => select(selection.length ? [] : eligible.slice(0, 100).map((r) => r.key))}
            >
              {selection.length
                ? 'Снять выбор'
                : eligible.length > 100
                  ? 'Выбрать первые 100'
                  : 'Выбрать все'}
            </Button>
            <Button disabled={busy || !selection.length} onClick={() => void request(true)}>
              Включить в план · {selection.length}
            </Button>
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
    </section>
  )
}
