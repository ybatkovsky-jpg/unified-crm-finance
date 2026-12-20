"use client"

import { useEffect, useState } from "react"
import { ArrowRightLeft } from "lucide-react"
import { confirmReassignments, listReassignments, type Reassignment } from "@/lib/api/org"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"

const format = new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeZone: "Europe/Moscow" })

export function ReassignmentDialog({ refresh }: { refresh: () => Promise<void> }) {
  const [open, setOpen] = useState(false)
  const [rows, setRows] = useState<Reassignment[]>()
  const [selected, select] = useState<string[]>([])
  const [review, setReview] = useState(false)
  const [error, fail] = useState("")
  const [revision, reload] = useState(0)
  const [busy, setBusy] = useState(false)
  const [notice, notify] = useState("")

  useEffect(() => {
    if (!open) return
    let current = true
    setRows(undefined); select([]); setReview(false); fail(""); notify("")
    listReassignments().then(result => { if (current) setRows(result.data) })
      .catch(e => { if (current) fail(e.message || "Не удалось получить список задач") })
    return () => { current = false }
  }, [open, revision])

  const chosen = rows?.filter(row => selected.includes(row.id)) ?? []
  async function confirm() {
    if (!chosen.length || busy || !review) return
    setBusy(true)
    try {
      const result = await confirmReassignments(chosen)
      setOpen(false)
      notify("Переназначено задач — " + result.count)
      await refresh()
    } catch (e) {
      fail(e instanceof Error ? e.message : "Не удалось изменить назначения")
    } finally { setBusy(false) }
  }
  return <>
    <Button variant="outline" onClick={() => setOpen(true)}><ArrowRightLeft />Сверить исполнителей</Button>
    {notice && <span role="status" className="text-sm">{notice}</span>}
    <Dialog open={open} onOpenChange={next => { if (!busy) setOpen(next) }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogTitle>{review ? "Подтвердите переназначение" : "Сверка открытых задач"}</DialogTitle>
        <p className="text-sm text-muted-foreground">
          Сравниваем исполнителей с назначениями по функции на плановую дату по Москве. В списке могут быть задачи с ручными изменениями.
          Персональные шаблоны, закрытые задачи и поручения с контролем пропускаются.
        </p>
        {error ? <div role="alert" className="space-y-3"><p className="text-destructive">{error}</p>
          <Button variant="outline" onClick={() => reload(r => r + 1)}>Обновить список</Button></div>
          : !rows ? <p role="status">Сверяем назначения…</p>
          : rows.length === 0 ? <p>Открытых задач для переназначения нет.</p>
          : <>
            <div className="max-h-[48vh] divide-y overflow-y-auto rounded-xl border">
              {(review ? chosen : rows).map(row => <label key={row.id} className="flex items-start gap-3 p-3 text-sm hover:bg-muted/50">
                {!review && <input type="checkbox" className="mt-1 size-4 shrink-0" checked={selected.includes(row.id)}
                  disabled={selected.length >= 100 && !selected.includes(row.id)}
                  onChange={e => select(e.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))}/>}
                <span className="min-w-0 space-y-1 break-words">
                  <span className="block font-semibold">{row.title}</span>
                  <span className="block text-xs text-muted-foreground">{row.functionName} · {format.format(new Date(row.planned))} · {row.reason}</span>
                  <span className="block">{row.oldName} → <strong className="text-primary">{row.newName}</strong></span>
                </span>
              </label>)}
            </div>
            <div className="flex flex-wrap justify-between gap-2">
              <Button variant="outline" disabled={busy} onClick={() => review ? setReview(false) : setOpen(false)}>{review ? "Назад" : "Отмена"}</Button>
              <Button disabled={!selected.length || busy} onClick={() => review ? confirm() : setReview(true)}>
                {review ? "Подтвердить перенос" : "Продолжить"} · {selected.length}
              </Button>
            </div>
          </>}
      </DialogContent>
    </Dialog>
  </>
}
