"use client"

/**
 * Личная настройка Google Календаря.
 * Доступна любому авторизованному пользователю (раздел не входит в RBAC:
 * каждый управляет только своим подключением).
 */

import { useCallback, useEffect, useState } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Loader2,
  RefreshCw,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"

interface GoogleCalendarStatus {
  configured: boolean
  connected: boolean
  googleEmail: string | null
  status: string | null
  lastError: string | null
  lastSyncedAt: string | null
}

interface ReconcileResult {
  skipped: boolean
  created: number
  updated: number
  removed: number
  failed: number
  error?: string
}

type Notice = { level: "success" | "error" | "info"; text: string }

const ERROR_REASONS: Record<string, string> = {
  access_denied: "Доступ к Google Календарю не предоставлен. Подключение не выполнено.",
  consent_required: "Google запросил подтверждение доступа. Попробуйте подключить календарь ещё раз.",
  not_configured: "Интеграция Google Календаря не настроена администратором.",
  state_mismatch: "Срок или проверка безопасности подключения истекли. Нажмите «Подключить» ещё раз.",
  missing_code: "Google не вернул код авторизации. Попробуйте ещё раз.",
  exchange_failed: "Не удалось подтвердить доступ у Google. Попробуйте подключить календарь ещё раз.",
  calendar_scope_missing:
    "Доступ к событиям Google Календаря не предоставлен. Нажмите «Подключить» снова и оставьте включённым разрешение на просмотр и редактирование событий.",
  connect_failed: "Не удалось начать подключение Google Календаря.",
  oauth_error: "Google отклонил запрос авторизации. Попробуйте ещё раз.",
}

function formatDateTime(value: string): string {
  return new Date(value).toLocaleString("ru-RU", {
    day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit",
  })
}

export default function GoogleCalendarSettingsPage() {
  const [status, setStatus] = useState<GoogleCalendarStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [busy, setBusy] = useState<"sync" | "disconnect" | null>(null)
  const [origin, setOrigin] = useState("")

  const loadStatus = useCallback(async () => {
    setLoadError(null)
    try {
      const res = await fetch("/api/integrations/google", { cache: "no-store" })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const json = await res.json()
      setStatus(json.data as GoogleCalendarStatus)
    } catch {
      setLoadError("Не удалось загрузить статус подключения Google Календаря.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    setOrigin(window.location.origin)
    void loadStatus()
    const params = new URLSearchParams(window.location.search)
    const google = params.get("google")
    if (google === "connected") {
      setNotice({ level: "success", text: "Google Календарь подключён. Задачи синхронизированы." })
    } else if (google === "error") {
      const reason = params.get("reason") ?? ""
      setNotice({
        level: "error",
        text: ERROR_REASONS[reason] ?? ERROR_REASONS.oauth_error,
      })
    }
    if (google) {
      params.delete("google")
      params.delete("reason")
      const query = params.toString()
      window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`)
    }
  }, [loadStatus])

  const connect = () => {
    window.location.href = "/api/integrations/google/connect"
  }

  const syncNow = async () => {
    setBusy("sync")
    setNotice(null)
    try {
      const res = await fetch("/api/integrations/google", { method: "POST" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setNotice({ level: "error", text: json.message || "Не удалось запустить синхронизацию." })
        return
      }
      setStatus(json.data as GoogleCalendarStatus)
      const result = json.result as ReconcileResult | undefined
      if (result && result.failed > 0) {
        setNotice({
          level: "error",
          text: `Синхронизация завершилась с ошибками (${result.failed}). ${result.error ?? "Попробуйте позже."}`,
        })
      } else if (result) {
        setNotice({
          level: "success",
          text: `Синхронизация завершена: создано ${result.created}, обновлено ${result.updated}, удалено ${result.removed}.`,
        })
      } else {
        setNotice({ level: "success", text: "Синхронизация завершена." })
      }
    } catch {
      setNotice({ level: "error", text: "Не удалось выполнить синхронизацию. Попробуйте позже." })
    } finally {
      setBusy(null)
    }
  }

  const disconnect = async () => {
    if (!window.confirm("Отключить Google Календарь? Уже созданные в Google события останутся в календаре.")) return
    setBusy("disconnect")
    setNotice(null)
    try {
      const res = await fetch("/api/integrations/google", { method: "DELETE" })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setNotice({ level: "error", text: json.message || "Не удалось отключить Google Календарь." })
        return
      }
      setStatus(json.data as GoogleCalendarStatus)
      setNotice({
        level: "info",
        text: "Google Календарь отключён. Задачи больше не синхронизируются; созданные ранее события остались в Google.",
      })
    } catch {
      setNotice({ level: "error", text: "Не удалось отключить Google Календарь. Попробуйте позже." })
    } finally {
      setBusy(null)
    }
  }

  if (loading) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <div className="flex items-center gap-2 py-12 text-muted-foreground">
          <Loader2 className="size-5 animate-spin" />
          Загрузка…
        </div>
      </div>
    )
  }

  if (loadError || !status) {
    return (
      <div className="container mx-auto min-w-0 p-3 sm:p-6">
        <Card>
          <CardContent className="space-y-3 pt-6">
            <p className="text-destructive">{loadError ?? "Не удалось загрузить статус."}</p>
            <Button variant="outline" onClick={() => { setLoading(true); void loadStatus() }}>
              <RefreshCw className="size-4" />
              <span className="ml-1.5">Повторить</span>
            </Button>
          </CardContent>
        </Card>
      </div>
    )
  }

  const needsReauth = status.connected && status.status === "needs_reauth"

  return (
    <div className="mx-auto w-full min-w-0 max-w-3xl space-y-6 p-3 sm:p-6">
      <div>
        <Link href="/calendar" className="text-sm underline">← Мой календарь</Link>
        <h1 className="signature-heading mt-2 flex items-center gap-2 text-3xl sm:text-4xl">
          <CalendarClock className="size-6" />
          Google Календарь
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Необязательное личное подключение. Каждый сотрудник подключает свой календарь сам.
        </p>
      </div>

      {notice && (
        <div
          role="status"
          className={`flex items-start gap-2 rounded-md border p-3 text-sm ${
            notice.level === "error"
              ? "border-destructive/50 bg-destructive/10 text-destructive"
              : notice.level === "success"
                ? "border-success/40 bg-success/10 text-success"
                : "border-border bg-muted/50"
          }`}
        >
          {notice.level === "error" ? (
            <AlertTriangle className="mt-0.5 size-4 shrink-0" />
          ) : notice.level === "success" ? (
            <CheckCircle2 className="mt-0.5 size-4 shrink-0" />
          ) : null}
          <span>{notice.text}</span>
        </div>
      )}

      {!status.configured && (
        <Card className="border-amber-500/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-amber-600" />
              Интеграция ещё не настроена администратором
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-2 text-sm text-muted-foreground">
            <p>
              Чтобы сотрудники могли подключать личные календари, в окружении приложения нужно задать
              <code className="mx-1 rounded bg-muted px-1">GOOGLE_CLIENT_ID</code> и
              <code className="mx-1 rounded bg-muted px-1">GOOGLE_CLIENT_SECRET</code> OAuth 2.0 Web-клиента
              Google Cloud.
            </p>
            <p>
              Разрешённый Redirect URI:{" "}
              <code className="break-all rounded bg-muted px-1">
                {origin}/api/integrations/google/callback
              </code>
            </p>
            <p>Для подключения нужен доступ к Google Calendar API (scope calendar.events).</p>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center justify-between gap-2">
            <span>Статус подключения</span>
            {status.connected ? (
              <Badge variant={needsReauth ? "destructive" : "default"}>
                {needsReauth ? "Требуется переподключение" : "Подключён"}
              </Badge>
            ) : (
              <Badge variant="outline">Не подключён</Badge>
            )}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {status.connected ? (
            <>
              <div className="text-sm">
                <p>
                  Аккаунт Google:{" "}
                  <span className="font-medium">{status.googleEmail ?? "неизвестен"}</span>
                </p>
                {status.lastSyncedAt && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    Последняя успешная синхронизация: {formatDateTime(status.lastSyncedAt)}
                  </p>
                )}
              </div>

              {status.lastError && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm text-destructive">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0" />
                  <span>{status.lastError}</span>
                </div>
              )}

              <div className="flex flex-wrap gap-2">
                {needsReauth ? (
                  <Button onClick={connect}>Подключить заново</Button>
                ) : (
                  <Button onClick={syncNow} disabled={busy !== null}>
                    {busy === "sync" ? (
                      <Loader2 className="size-4 animate-spin" />
                    ) : (
                      <RefreshCw className="size-4" />
                    )}
                    <span className="ml-1.5">{busy === "sync" ? "Синхронизация…" : "Синхронизировать сейчас"}</span>
                  </Button>
                )}
                <Button variant="outline" onClick={disconnect} disabled={busy !== null}>
                  Отключить Google Календарь
                </Button>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Подключите свой Google Календарь, чтобы задачи с датой, временем и продолжительностью,
                назначенные на вас, автоматически появлялись в нём вместе с напоминаниями.
                Без подключения CRM продолжает работать как обычно.
              </p>
              <Button onClick={connect} disabled={!status.configured}>
                <CalendarClock className="size-4" />
                <span className="ml-1.5">Подключить Google Календарь</span>
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Как это работает</CardTitle>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <ul className="list-disc space-y-1.5 pl-5">
            <li>
              В Google Календарь попадают назначенные на вас активные задачи, у которых указаны дата,
              время начала и продолжительность. Длительность события равна продолжительности задачи.
            </li>
            <li>
              Напоминания, отмеченные в задаче (за день, 2 часа, час, 30 или 15 минут), создаются
              одновременно в CRM и как уведомления Google Календаря.
            </li>
            <li>
              При изменении задачи её событие обновляется. Если задача выполнена, отменена или удалена,
              событие удаляется из Google Календаря.
            </li>
            <li>
              При создании или переносе задачи CRM предупредит, если на это время у вас или у исполнителя
              уже есть события в Google Календаре или активные задачи в CRM. Предупреждение не запрещает
              сохранить задачу.
            </li>
            <li>События Google видны в календаре CRM только для просмотра. Изменять их можно в Google. Задачи синхронизируются из CRM в Google.</li>
          </ul>
          <p className="pt-1">
            <Link href="/tasks" className="text-primary underline">
              Перейти к моим задачам
            </Link>
          </p>
        </CardContent>
      </Card>
    </div>
  )
}
