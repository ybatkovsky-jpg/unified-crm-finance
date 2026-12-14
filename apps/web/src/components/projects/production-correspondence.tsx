"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { parseApiError } from "@/lib/api/shared"

interface ProductionMessage {
  id: string
  direction: "incoming" | "outgoing"
  status: string
  addressFrom: string
  addressTo: string
  subject: string
  body: string
  warning: string | null
  createdAt: string
  Attachment: { id: string; name: string; size: number }[]
}

const mailStatus: Record<string, string> = {
  sent: "Отправлено", sending: "Ожидает подтверждения отправки", failed: "Отправка не подтверждена", received: "Получено",
}

export function ProductionCorrespondence({
  id, address, canEdit, onDateConfirmed,
}: {
  id: string
  address?: string | null
  canEdit: boolean
  onDateConfirmed: (date: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [messages, setMessages] = useState<ProductionMessage[] | null>(null)
  const [unmatched, setUnmatched] = useState<ProductionMessage[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [note, setNote] = useState("")
  const [date, setDate] = useState("")
  const pendingSend = useRef<string | null>(null)
  const url = `/api/productions/${id}/mail`

  const refresh = useCallback(async () => {
    const response = await fetch(url)
    if (!response.ok) return parseApiError(response)
    const { data } = await response.json() as { data: { messages: ProductionMessage[]; unmatched: ProductionMessage[] } }
    setMessages(data.messages)
    setUnmatched(data.unmatched)
  }, [url])

  useEffect(() => {
    if (!open) return
    void refresh().catch((err) => setError(err.message))
  }, [open, refresh])

  useEffect(() => {
    if (!open || !canEdit || busy) return
    const timer = window.setInterval(async () => {
      if (document.visibilityState !== "visible") return
      try {
        const response = await fetch(url, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "sync" }),
        })
        if (response.ok) await refresh()
      } catch {
        // Ручная проверка показывает ошибку подключения в интерфейсе.
      }
    }, 45000)
    return () => window.clearInterval(timer)
  }, [open, canEdit, busy, url, refresh])

  const perform = async (action: string, values: Record<string, string> = {}) => {
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      if (action === "send") pendingSend.current ??= crypto.randomUUID()
      const response = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ...values, ...(action === "send" ? { requestId: pendingSend.current } : {}) }),
      })
      if (action === "send" && response.status === 502) pendingSend.current = null
      if (!response.ok) await parseApiError(response)
      const { data } = await response.json()
      if (action === "send") {
        if (data.status !== "sending") pendingSend.current = null
        if (data.status === "sent") setNote("")
        setStatus(mailStatus[data.status] ?? "Проверьте статус отправки в переписке.")
      }
      if (action === "sync") setStatus(data.processed ? `Получено писем: ${data.processed}.` : "Новых писем нет.")
      if (action === "attach") setStatus("Письмо привязано к наряду.")
      if (action === "confirm-date") {
        setStatus("Срок подтверждён.")
        onDateConfirmed(values.date)
      }
      await refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : "Не удалось выполнить действие.")
      await refresh().catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }

  return (
    <details className="border-t pt-2" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-ring">Переписка по наряду</summary>
      {open && <div className="space-y-4 pb-2">
        {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
        {status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
        {canEdit && <form className="space-y-2" onSubmit={(event) => {
          event.preventDefault()
          void perform("send", { note })
        }}>
          <p className="text-sm text-muted-foreground">{address ? `Получатель: ${address}` : "Укажите email в карточке партнёра."}</p>
          <Label htmlFor={`mail-note-${id}`}>Уточнение к письму</Label>
          <Textarea id={`mail-note-${id}`} rows={2} maxLength={5000} value={note}
            onChange={(event) => setNote(event.target.value)} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" type="submit" disabled={busy || !address}>Отправить наряд</Button>
            <Button size="sm" type="button" variant="outline" disabled={busy}
              onClick={() => perform("sync")}>Проверить ответы</Button>
          </div>
        </form>}
        {!messages && !error && <p role="status" className="text-sm text-muted-foreground">Загружаем письма…</p>}
        {messages?.length === 0 && <p className="text-sm text-muted-foreground">Переписки по наряду пока нет.</p>}
        {messages?.map((message) => (
          <article key={message.id} className="min-w-0 space-y-1 rounded-lg border bg-card p-3 text-sm">
            <p className="break-words font-medium">{message.subject}</p>
            <p className="break-all text-xs text-muted-foreground">
              {mailStatus[message.status] ?? message.status} · {message.direction === "incoming" ? message.addressFrom : message.addressTo}
              {" · "}{new Date(message.createdAt).toLocaleString("ru-RU")}
            </p>
            <p className="whitespace-pre-wrap break-words">{message.body}</p>
            {message.warning && <p className="text-sm text-muted-foreground">{message.warning}</p>}
            {message.Attachment.length > 0 && <ul className="space-y-1">
              {message.Attachment.map((file) => (
                <li key={file.id}><a className="break-all underline underline-offset-4" href={`/api/productions/mail/attachments/${file.id}`}>
                  Скачать {file.name}
                </a></li>
              ))}
            </ul>}
          </article>
        ))}
        {canEdit && messages?.some((message) => message.direction === "incoming") && (
          <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => {
            event.preventDefault()
            void perform("confirm-date", { date })
          }}>
            <div className="space-y-1">
              <Label htmlFor={`mail-date-${id}`}>Согласованный срок готовности</Label>
              <Input id={`mail-date-${id}`} type="date" required value={date} onChange={(event) => setDate(event.target.value)} />
            </div>
            <Button type="submit" variant="outline" disabled={busy || !date}>Подтвердить срок</Button>
          </form>
        )}
        {canEdit && unmatched.length > 0 && (
          <details className="border-t pt-2">
            <summary className="cursor-pointer py-2 text-sm font-medium">Письма без наряда · {unmatched.length}</summary>
            <ul className="space-y-2">
              {unmatched.map((message) => (
                <li key={message.id} className="min-w-0 space-y-1 rounded-lg border bg-card p-3 text-sm">
                  <p className="break-words font-medium">{message.subject}</p>
                  <p className="break-all text-muted-foreground">{message.addressFrom}</p>
                  <p className="line-clamp-2 whitespace-pre-wrap break-words">{message.body}</p>
                  <Button size="sm" variant="outline" type="button" disabled={busy}
                    onClick={() => perform("attach", { mailId: message.id })}>Привязать к этому наряду</Button>
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>}
    </details>
  )
}
