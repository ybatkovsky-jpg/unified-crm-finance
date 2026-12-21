import type { movePreview } from '@/lib/org/move-preview'

export function MovePreview({ impact }: { impact: ReturnType<typeof movePreview> }) {
  if (!impact) return null
  return (
    <section
      className="min-w-0 space-y-2 break-words rounded-xl bg-muted p-3 text-sm"
      aria-label="Что изменится при переносе"
    >
      <div aria-live="polite">
        <p>Сейчас — {impact.from}</p>
        <p className="font-semibold">После переноса — {impact.to}</p>
        <p className="mt-2">
          Подотделов — {impact.departments.length} · Функций — {impact.functions.length}
        </p>
        <p>
          Назначений — {impact.assignments} · Сотрудников — {impact.employees}
        </p>
      </div>
      {!!(impact.departments.length || impact.functions.length) && (
        <details>
          <summary className="cursor-pointer font-medium text-primary">
            Что переместится вместе с веткой
          </summary>
          <div className="mt-2 max-h-44 space-y-2 overflow-auto">
            {impact.departments.map((d) => (
              <p key={d.id}>Отдел «{d.name}»</p>
            ))}
            {impact.functions.map((f) => (
              <div key={f.id}>
                <p className="font-medium">{f.name}</p>
                {f.FunctionAssignment?.map((a) => (
                  <p key={a.id}>
                    {a.role === 'head' ? 'Руководитель' : 'Исполнитель'} — {a.User.name || a.User.email}
                  </p>
                ))}
              </div>
            ))}
          </div>
        </details>
      )}
      <p className="text-xs text-muted-foreground">
        Назначения, конечные продукты, обязанности, замещения, задачи и шаблоны сохранятся. Права доступа не
        изменятся.
      </p>
    </section>
  )
}
