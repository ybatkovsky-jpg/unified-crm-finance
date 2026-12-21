'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { buttonVariants } from '@/components/ui/button'

type Template = { id: string; title: string; versions: { number: number }[] }
type Entry = {
  id: string
  title: string
  versions: { id: string; number: number; _count: { runs: number } }[]
}

export function ProcessRegistry({ manage, templates }: { manage: boolean; templates: Template[] }) {
  const [entries, setEntries] = useState<Entry[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    if (!manage) return
    fetch('/api/org/process-graphs', { cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw Error()
        setEntries((await response.json()).drafts)
      })
      .catch(() => setError('Не удалось загрузить схемы. Обновите страницу.'))
  }, [manage])
  const action = buttonVariants({ variant: 'outline', size: 'sm' })
  return (
    <>
      <nav className="flex flex-wrap items-center gap-2">
        {manage && (
          <Link className={buttonVariants()} href="/org/processes/graph">
            + Новый процесс
          </Link>
        )}
        <Link className={action} href="/org/processes/runs">
          Запуски и история
        </Link>
        {manage && (
          <Link className={action} href="/org/processes/triggers">
            Автоматизация
          </Link>
        )}
      </nav>
      {error && <p role="alert">{error}</p>}
      {manage && (
        <section className="divide-y overflow-hidden rounded-xl border bg-card">
          {!entries && !error && <p className="p-5">Загрузка схем…</p>}
          {entries?.length === 0 && !templates.length && (
            <p className="p-6 text-muted-foreground">
              Процессов пока нет. Создайте схему и опубликуйте первую версию.
            </p>
          )}
          {entries?.map((d) => {
            const version = d.versions[0]
            const active = d.versions.reduce((n, v) => n + v._count.runs, 0)
            return (
              <article className="flex flex-wrap items-center gap-3 p-4" key={d.id}>
                <div className="min-w-40 flex-1">
                  <h2 className="font-semibold">{d.title}</h2>
                  <p className="text-sm text-muted-foreground">
                    {version
                      ? 'Опубликована версия ' + version.number + ' · Незавершённых запусков ' + active
                      : 'Черновик'}
                  </p>
                </div>
                <Link className={action} href={'/org/processes/graph?id=' + d.id}>
                  Схема
                </Link>
                <Link className={action} href={'/org/processes/graph?duplicate=' + d.id}>
                  Создать копию
                </Link>
                {version && (
                  <>
                    <Link className={action} href={'/org/processes/triggers?version=' + version.id}>
                      Условия старта
                    </Link>
                    <Link className={action} href={'/org/processes/runs?draft=' + d.id}>
                      История
                    </Link>
                    <Link
                      className={buttonVariants({ size: 'sm' })}
                      href={'/org/processes/runs?version=' + version.id}
                    >
                      Запустить
                    </Link>
                  </>
                )}
              </article>
            )
          })}
          {templates.map((t) => (
            <article key={t.id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="flex-1">
                {t.title}
                <p className="text-sm text-muted-foreground">
                  Последовательный шаблон · Версия {t.versions[0]?.number}
                </p>
              </div>
              <Link className={action} href={'/org/processes/graph?copy=' + t.id}>
                Создать схему из шагов
              </Link>
            </article>
          ))}
        </section>
      )}
      <nav className="flex flex-wrap gap-4 text-sm text-primary">
        {manage && <Link href="/org/kpi">Показатели функций</Link>}
        <Link href="/org/reports">Управленческие отчёты</Link>
        <Link href="/org/week-plans">Недельное планирование</Link>
      </nav>
    </>
  )
}
