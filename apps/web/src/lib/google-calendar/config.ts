/**
 * Конфигурация Google OAuth / Calendar API.
 *
 * Переменные окружения (см. .env.example):
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET — OAuth 2.0 Web client из Google Cloud Console.
 *   GOOGLE_REDIRECT_URI — необязательно; иначе APP_URL + /api/integrations/google/callback
 *                         либо origin из x-forwarded-* / request.url.
 */

export const GOOGLE_OAUTH_STATE_COOKIE = "google_oauth_state"
export const GOOGLE_CALENDAR_CALLBACK_PATH = "/api/integrations/google/callback"

export const GOOGLE_CALENDAR_EVENTS_SCOPE =
  "https://www.googleapis.com/auth/calendar.events"

export const GOOGLE_CALENDAR_SCOPES = [
  "openid",
  "email",
  GOOGLE_CALENDAR_EVENTS_SCOPE,
] as const

/** Проверяет, что Google реально выдал доступ к событиям календаря. */
export function hasGoogleCalendarEventsScope(scope: string | null | undefined): boolean {
  return (scope ?? "").split(/\s+/).includes(GOOGLE_CALENDAR_EVENTS_SCOPE)
}

export class GoogleCalendarNotConfiguredError extends Error {
  constructor() {
    super("Google Календарь не настроен администратором: задайте GOOGLE_CLIENT_ID и GOOGLE_CLIENT_SECRET.")
    this.name = "GoogleCalendarNotConfiguredError"
  }
}

export function isGoogleCalendarConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim())
}

export function getGoogleOAuthCredentials(): { clientId: string; clientSecret: string } {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) throw new GoogleCalendarNotConfiguredError()
  return { clientId, clientSecret }
}

interface RequestLike {
  headers: Headers
  url?: string
}

/** Публичный origin приложения (для редиректов OAuth и ссылок в событиях). */
export function getPublicOrigin(request: RequestLike): string {
  const forwardedProto = request.headers.get("x-forwarded-proto")?.split(",")[0]?.trim()
  const forwardedHost = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim()
  const fallbackUrl = request.url ? new URL(request.url) : null
  const proto = forwardedProto || fallbackUrl?.protocol.replace(":", "") || "http"
  const host = forwardedHost || request.headers.get("host") || fallbackUrl?.host || "localhost:3000"
  const localHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host)
  if (!localHost) return `${proto}://${host}`
  // За прокси Host может оказаться localhost: используем настроенный публичный APP_URL.
  const configured = process.env.APP_URL?.trim()
  if (configured) return configured.replace(/\/+$/, "")
  return `${proto}://${host}`
}

export function getGoogleRedirectUri(request: RequestLike): string {
  const explicit = process.env.GOOGLE_REDIRECT_URI?.trim()
  if (explicit) return explicit
  return `${getPublicOrigin(request)}${GOOGLE_CALENDAR_CALLBACK_PATH}`
}
