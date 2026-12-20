"use client"

import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import FullCalendar from "@fullcalendar/react"
import dayGrid from "@fullcalendar/daygrid"
import timeGrid from "@fullcalendar/timegrid"
import list from "@fullcalendar/list"
import ru from "@fullcalendar/core/locales/ru"
import type { EventApi, EventInput } from "@fullcalendar/core"
import { ChevronLeft, ChevronRight, RefreshCw, Settings2 } from "lucide-react"
import { Button, buttonVariants } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import "./calendar.css"

const plugins = [dayGrid, timeGrid, list]
const views = { dayGridMonth: "Месяц", timeGridWeek: "Неделя", timeGridDay: "День", listWeek: "Повестка" }
const sources = { crm: "Задачи CRM", org: "Орг-задачи", project: "Внутренние проекты", google: "Google" }
type Source = keyof typeof sources
type Status = { configured: boolean; connected: boolean; status: string | null }

export default function CalendarPage() {
  const calendar = useRef<FullCalendar>(null)
  const [status, setStatus] = useState<Status>()
  const [statusError, setStatusError] = useState(false)
  const [warning, setWarning] = useState("")
  const [loading, setLoading] = useState(false)
  const [selected, setSelected] = useState<EventApi>()
  const [title, setTitle] = useState("")
  const [view, setView] = useState("")
  const [hidden, setHidden] = useState<Source[]>([])

  const [revision, setRevision] = useState(0)
  useEffect(() => {
    setStatusError(false)
    const controller = new AbortController()
    fetch("/api/integrations/google", { signal: controller.signal, cache: "no-store" })
      .then(async response => {
        if (!response.ok) throw new Error()
        setStatus((await response.json()).data)
      })
      .catch(() => { if (!controller.signal.aborted) setStatusError(true) })
    return () => controller.abort()
  }, [revision])

  const [period, setPeriod] = useState("")
  const [items, setItems] = useState<(EventInput & { sourceKind: Source })[]>([])
  useEffect(() => {
    if (!period) return
    const controller = new AbortController()
    async function load() {
      setLoading(true)
      setWarning("")
      setItems([])
      try {
        const response = await fetch("/api/integrations/google?" + period, { cache: "no-store", signal: controller.signal })
        if (!response.ok) throw new Error()
        const data = await response.json()
        if (controller.signal.aborted) return
        setItems(data.events)
        if (data.unavailable) setWarning("События Google недоступны. Проверьте подключение.")
      } catch {
        if (!controller.signal.aborted) setWarning("Не удалось загрузить календарь. Нажмите «Обновить».")
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }
    void load()
    return () => controller.abort()
  }, [period, revision])

  const source = selected?.extendedProps.sourceKind as Source | undefined
  return <section className="work-calendar min-w-0 space-y-4 p-3 sm:p-6">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="signature-heading text-3xl">Мой календарь</h1>
      <Link href="/calendar/sync" className={buttonVariants({ variant: "outline" })}><Settings2 />Синхронизация</Link>
    </div>
    {status && (!status.connected || status.status === "needs_reauth") && (
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4 text-sm">
        <p>{status.connected ? "Обновите доступ к событиям Google." : "Подключите Google, чтобы видеть личные события рядом с задачами."}</p>
        <a className={buttonVariants()} href={status.configured ? "/api/integrations/google/connect" : "/calendar/sync"}>
          {status.configured ? "Подключить Google Календарь" : "Настройки подключения"}
        </a>
      </div>
    )}
    {(warning || statusError) && <p role="alert">{warning || "Не удалось проверить подключение Google."}</p>}
    <div className="rounded-xl border bg-card p-2 shadow-sm sm:p-4">
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button variant="outline" onClick={() => calendar.current?.getApi().today()}>Сегодня</Button>
        <Button variant="ghost" size="icon" aria-label="Назад" onClick={() => calendar.current?.getApi().prev()}><ChevronLeft /></Button>
        <Button variant="ghost" size="icon" aria-label="Вперёд" onClick={() => calendar.current?.getApi().next()}><ChevronRight /></Button>
        <h2 className="mr-auto text-lg font-semibold first-letter:uppercase">{title}</h2>
        <select className="rounded-lg border bg-background p-2 text-sm" aria-label="Вид календаря" value={view} onChange={e => calendar.current?.getApi().changeView(e.target.value)}>
          {Object.entries(views).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </select>
        <Button variant="ghost" size="icon" aria-label="Обновить" onClick={() => setRevision(value => value + 1)}><RefreshCw className={loading ? "animate-spin" : ""} /></Button>
      </div>
      <div className="mb-4 flex flex-wrap gap-3 text-sm">
        {Object.entries(sources).map(([key, label]) => {
          const kind = key as Source
          return <button key={key} aria-pressed={!hidden.includes(kind)} className="flex items-center gap-2 aria-[pressed=false]:opacity-50 aria-[pressed=false]:line-through"
            onClick={() => setHidden(old => old.includes(kind) ? old.filter(k => k !== kind) : [...old, kind])}>
            <span className={"size-2.5 rounded-full source-" + key} />{label}
          </button>
        })}
      </div>
      <FullCalendar ref={calendar} plugins={plugins} locale={ru} headerToolbar={false}
        initialView={typeof window !== "undefined" && window.innerWidth < 640 ? "listWeek" : "dayGridMonth"}
        datesSet={({ view, startStr, endStr }) => {
          setTitle(view.title)
          setView(view.type)
          setPeriod(new URLSearchParams({ start: startStr, end: endStr }).toString())
        }}
        events={items.filter(item => !hidden.includes(item.sourceKind))} height="auto" dayMaxEvents={3}
        nowIndicator navLinks eventInteractive displayEventEnd={false}
        eventClassNames={({ event }) => ["source-" + event.extendedProps.sourceKind]}
        eventClick={({ event }) => setSelected(event)}
      />
    </div>
    <Dialog open={Boolean(selected)} onOpenChange={open => { if (!open) setSelected(undefined) }}>
      <DialogContent>
        <DialogTitle className="break-words pr-6">{selected?.title}</DialogTitle>
        <p>{source && sources[source]} · {selected?.start?.toLocaleString("ru-RU", selected.allDay ? { dateStyle: "long" } : { dateStyle: "medium", timeStyle: "short" })}</p>
        {selected?.end && !selected.allDay && <p>До {selected.end.toLocaleString("ru-RU")}</p>}
        {selected && source !== "google" && <Link className="underline" href={"/tasks#task-" + selected.id}>Открыть задачу</Link>}
      </DialogContent>
    </Dialog>
  </section>
}
