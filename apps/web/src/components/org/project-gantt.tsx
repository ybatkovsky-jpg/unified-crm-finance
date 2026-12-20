import { progress, statuses, type Project } from '@/lib/api/org-projects'
import { ganttBounds, ganttWindow } from '@/lib/org/project-gantt'

const date = (ms: number) => new Date(ms).toLocaleDateString('ru-RU', { timeZone: 'Europe/Moscow' })

export default function ProjectGantt({ project }: { project: Project }) {
  const tasks = project.stages.flatMap(s => s.tasks)
  const bounds = ganttBounds(tasks, project.deadline)
  if (!bounds) return <p>Нет сроков для диаграммы.</p>
  const position = (ms: number) => Math.max(0, Math.min(100, (ms - bounds.start) / (bounds.end - bounds.start) * 100))
  return <section aria-label="Диаграмма Ганта" className="space-y-3 rounded-xl border p-3">
    <p className="text-sm text-muted-foreground">Сроки и зависимости · только просмотр. Задачи без длительности показаны точкой.</p>
    <div className="overflow-x-auto">
      <div className="min-w-[640px] space-y-2">
        <div className="grid grid-cols-[260px_1fr] gap-3 text-xs">
          <span>Этап / задача</span><div className="flex justify-between"><span>{date(bounds.start)}</span><span>{date(bounds.end)}</span></div>
        </div>
        {project.stages.map(stage => {
          const summary = progress(stage.tasks)
          const windows = stage.tasks.flatMap(t => { const w = ganttWindow(t); return w ? [w] : [] })
          const from = windows.length ? position(Math.min(...windows.map(w => w.start))) : 0
          const to = windows.length ? position(Math.max(...windows.map(w => w.end))) : 0
          return <div key={stage.id} className="space-y-1">
            <div className="grid grid-cols-[260px_1fr] items-center gap-3 bg-muted p-2 text-sm font-semibold">
              <span>{stage.name} · {summary.percent}%</span>
              <div className="relative h-4 rounded bg-background">{windows.length > 0 && <div className="absolute h-full min-w-1 rounded bg-primary/40" style={{ left: from + '%', width: (to - from) + '%' }} />}</div>
            </div>
            {stage.tasks.map(task => {
              const w = ganttWindow(task)
              const left = w ? position(w.start) : 0
              const width = w ? position(w.end) - left : 0
              return <div key={task.id} className="grid grid-cols-[260px_1fr] items-center gap-3 border-b p-2 text-xs">
                <div className="min-w-0 break-words"><p className="font-medium">{task.title}</p><p>{statuses[task.status]} · {w ? date(w.start) : 'Без срока'}</p>
                  {(task.orgPredecessors ?? []).map(({ predecessorId }) => <p key={predecessorId}>Зависит от: {tasks.find(t => t.id === predecessorId)?.title ?? predecessorId}</p>)}
                </div>
                <div className="relative h-6 rounded bg-muted">{w && <div title={date(w.start) + ' — ' + date(w.end)} className={'absolute top-1 h-4 min-w-1 rounded ' + (task.status === 'done' ? 'bg-emerald-600' : task.status === 'in_progress' ? 'bg-amber-500' : 'bg-primary')} style={{ left: 'calc(' + left + '% - ' + (left === 100 ? '4px' : '0px') + ')', width: width + '%' }} />}</div>
              </div>
            })}
          </div>
        })}
      </div>
    </div>
  </section>
}
