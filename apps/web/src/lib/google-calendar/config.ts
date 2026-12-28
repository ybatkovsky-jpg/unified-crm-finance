/**
 * Конфигурация Google OAuth / Calendar API.
 *
 * Переменные окружения (см. .env.example):
 *   GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET — OAuth 2.0 Web client из Google Cloud Console.
 *   APP_URL — явно настроенный публичный origin приложения (обязателен для OAuth-редиректов).
 *   GOOGLE_REDIRECT_URI — необязательно; иначе APP_URL + /api/integrations/google/callback.
 *   Заголовки X-Forwarded-Host / X-Forwarded-Proto / Host для origin НЕ используются.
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
    super("Google Календарь не настроен администратором: задайте GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET и APP_URL.")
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

/**
 * Явно настроенный публичный origin приложения: APP_URL, либо origin из
 * GOOGLE_REDIRECT_URI. Произвольные заголовки запроса не используются.
 */
export function getConfiguredPublicOrigin(): string | null {
  for (const raw of [process.env.APP_URL, process.env.GOOGLE_REDIRECT_URI]) {
    const value = raw?.trim()
    if (!value) continue
    try {
      const url = new URL(value)
      if (url.protocol === "http:" || url.protocol === "https:") return url.origin
    } catch { /* invalid configuration value */ }
  }
  return null
}

/** Публичный origin приложения для OAuth-редиректов (только явная конфигурация). */
export function getPublicOrigin(request?: RequestLike): string {
  const configured = getConfiguredPublicOrigin()
  if (!configured) throw new GoogleCalendarNotConfiguredError()
  return configured
}

export function getGoogleRedirectUri(request: RequestLike): string {
  const explicit = process.env.GOOGLE_REDIRECT_URI?.trim()
  if (explicit) return explicit
  return `${getPublicOrigin(request)}${GOOGLE_CALENDAR_CALLBACK_PATH}`
}
