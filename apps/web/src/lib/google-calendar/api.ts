/**
 * REST-клиент Google Calendar API v3 (events.insert/patch/delete/list).
 * Использует только встроенный fetch; access token получает сервисный слой.
 */

import type { GoogleCalendarEventResource, GoogleEventPayload } from "./task-event"

const CALENDAR_API = "https://www.googleapis.com/calendar/v3"
const HTTP_TIMEOUT_MS = 10_000

export class GoogleCalendarApiError extends Error {
  status: number
  reason?: string
  constructor(message: string, status: number, reason?: string) {
    super(message)
    this.name = "GoogleCalendarApiError"
    this.status = status
    this.reason = reason
  }
}

function eventsUrl(calendarId: string, eventId?: string): string {
  const base = `${CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`
  return eventId ? `${base}/${encodeURIComponent(eventId)}` : base
}

async function readError(response: Response): Promise<GoogleCalendarApiError> {
  const json = (await response.json().catch(() => null)) as
    | { error?: { message?: string; errors?: Array<{ reason?: string }> } }
    | null
  const message = json?.error?.message || `Google Calendar API HTTP ${response.status}`
  const reason = json?.error?.errors?.[0]?.reason
  return new GoogleCalendarApiError(message, response.status, reason)
}

async function googleFetch(
  accessToken: string,
  url: string,
  init: RequestInit = {}
): Promise<Response> {
  let response: Response
  try {
    response = await fetch(url, {
      ...init,
      headers: {
        ...(init.headers ?? {}),
        Authorization: `Bearer ${accessToken}`,
      },
      cache: "no-store",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw new GoogleCalendarApiError(
      error instanceof Error ? error.message : "Google Calendar API is unavailable",
      0
    )
  }
  if (!response.ok) throw await readError(response)
  return response
}

export async function listGoogleCalendarEvents(
  accessToken: string,
  timeMin: Date,
  timeMax: Date,
  calendarId = "primary"
): Promise<GoogleCalendarEventResource[]> {
  const url = new URL(eventsUrl(calendarId))
  url.searchParams.set("timeMin", timeMin.toISOString())
  url.searchParams.set("timeMax", timeMax.toISOString())
  url.searchParams.set("singleEvents", "true")
  url.searchParams.set("orderBy", "startTime")
  url.searchParams.set("maxResults", "2500")
  const events: GoogleCalendarEventResource[] = []
  do {
    const response = await googleFetch(accessToken, url.toString())
    const page: { items?: GoogleCalendarEventResource[]; nextPageToken?: string } = await response.json()
    events.push(...(page.items ?? []))
    if (!page.nextPageToken) return events
    url.searchParams.set("pageToken", page.nextPageToken)
  } while (true)

}

export async function insertGoogleCalendarEvent(
  accessToken: string,
  event: GoogleEventPayload,
  calendarId = "primary"
): Promise<string> {
  const response = await googleFetch(accessToken, eventsUrl(calendarId), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  })
  const json = (await response.json().catch(() => ({}))) as { id?: string }
  if (typeof json.id !== "string" || !json.id) {
    throw new GoogleCalendarApiError("Google Calendar API did not return event id", 502)
  }
  return json.id
}

export async function patchGoogleCalendarEvent(
  accessToken: string,
  eventId: string,
  event: GoogleEventPayload,
  calendarId = "primary"
): Promise<void> {
  await googleFetch(accessToken, eventsUrl(calendarId, eventId), {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(event),
  })
}

/** Удаляет событие; 404/410 считаются успехом (события уже нет). */
export async function deleteGoogleCalendarEvent(
  accessToken: string,
  eventId: string,
  calendarId = "primary"
): Promise<void> {
  try {
    await googleFetch(accessToken, eventsUrl(calendarId, eventId), { method: "DELETE" })
  } catch (error) {
    if (error instanceof GoogleCalendarApiError && (error.status === 404 || error.status === 410)) return
    throw error
  }
}
