'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import type { Duties } from '@/lib/api/duties'

type Preview = {
  version: number
  recipients: { id: string; name: string | null; reason: string | null }[]
  count: number
  limit: number
}

export function FunctionLearning({
  functionId,
  programs,
}: {
  functionId: string
  programs: Duties['programs']
}) {
  const [id, select] = useState('')
  const [preview, show] = useState<Preview>()
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [notice, report] = useState('')
  if (!programs.length)
    return (
      <p className="text-sm text-muted-foreground">
        Чтобы назначить обучение, выберите действующую программу и сохраните обязанности.
      </p>
    )
  async function request(confirm: boolean) {
    setBusy(true)
    fail('')
    report('')
    try {
      const response = await fetch('/api/learning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: confirm ? 'assign-function' : 'preview-function',
          id,
          functionId,
          expected: confirm ? preview?.recipients.filter((r) => !r.reason).map((r) => r.id) : undefined,
        }),
      })
      const result = await response.json()
      if (!response.ok) throw Error(result.message || result.error || 'Не удалось назначить обучение')
      if (confirm) {
        show(undefined)
        report('Новых назначений — ' + result.count)
      } else show(result)
    } catch (e) {
      show(undefined)
      fail(e instanceof Error ? e.message : 'Не удалось получить список сотрудников')
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="mt-4 space-y-3 border-t pt-4">
      <h3 className="font-semibold">Назначить обучение по функции</h3>
      <p className="text-sm text-muted-foreground">
        Выберите сохранённую программу. Сотрудники функции с подходящей ролью получат задачу и уведомление
        только после подтверждения.
      </p>
      <div className="flex flex-wrap gap-2">
        <select
          aria-label="Программа для назначения"
          className="min-h-10 max-w-full rounded-lg border bg-background px-3 text-sm"
          disabled={busy}
          value={id}
          onChange={(e) => {
            select(e.target.value)
            show(undefined)
            fail('')
            report('')
          }}
        >
          <option value="">Выберите программу</option>
          {programs.map((p) => (
            <option value={p.id} key={p.id}>
              {p.title}
            </option>
          ))}
        </select>
        <Button variant="outline" disabled={busy || !id} onClick={() => void request(false)}>
          Проверить получателей
        </Button>
      </div>
      {preview && (
        <>
          <p>
            Редакция {preview.version} · Новых назначений {preview.count}
          </p>
          {!preview.recipients.length && <p>На функцию пока никто не назначен.</p>}
          <ul className="space-y-1 text-sm">
            {preview.recipients.map((r) => (
              <li key={r.id}>
                {r.name || 'Сотрудник без имени'} — {r.reason || 'Получит задание'}
              </li>
            ))}
          </ul>
          {preview.count > preview.limit && (
            <p role="alert">Лимит одного назначения — {preview.limit} сотрудников.</p>
          )}
          <Button
            disabled={busy || !preview.count || preview.count > preview.limit}
            onClick={() => void request(true)}
          >
            Подтвердить назначение
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
    </section>
  )
}
