/**
 * GET /api/integrations/google/callback — OAuth callback Google.
 * Проверяет state из HttpOnly cookie, обменивает code, сохраняет refresh token
 * и запускает первичную синхронизацию задач пользователя.
 */

import { timingSafeEqual } from "node:crypto"
import { cookies } from "next/headers"
import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { sessionCookieOptions } from "@/lib/auth/cookies"
import {
  GOOGLE_OAUTH_STATE_COOKIE,
  getConfiguredPublicOrigin,
  getGoogleRedirectUri,
} from "@/lib/google-calendar/config"
import { GoogleOAuthError } from "@/lib/google-calendar/oauth"
import {
  completeGoogleCalendarConnection,
  reconcileUserTaskCalendar,
} from "@/lib/google-calendar/service"

export const dynamic = "force-dynamic"

function errorReason(error: string | null): string {
  if (error === "access_denied") return "access_denied"
  if (error === "consent_required") return "consent_required"
  return "oauth_error"
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const origin = getConfiguredPublicOrigin()
  if (!origin) {
    return NextResponse.json({ error: "Google Календарь не настроен (APP_URL)." }, { status: 503 })
  }
  const session = await getSession()
  if (!session) {
    return NextResponse.redirect(new URL("/login", origin))
  }

  const clearState = (response: NextResponse): NextResponse => {
    response.cookies.set(GOOGLE_OAUTH_STATE_COOKIE, "", {
      httpOnly: true,
      sameSite: "lax",
      secure: sessionCookieOptions.secure,
      path: "/api/integrations/google",
      maxAge: 0,
    })
    return response
  }
  const fail = (reason: string): NextResponse =>
    clearState(
      NextResponse.redirect(
        new URL(`/calendar/sync?google=error&reason=${encodeURIComponent(reason)}`, origin)
      )
    )

  const params = request.nextUrl.searchParams
  if (params.get("error")) return fail(errorReason(params.get("error")))
  if (params.get("code") === null) return fail("missing_code")

  const state = params.get("state") ?? ""
  const storedState = (await cookies()).get(GOOGLE_OAUTH_STATE_COOKIE)?.value ?? ""
  const stateMatches =
    state.length > 0 &&
    state.length === storedState.length &&
    timingSafeEqual(Buffer.from(state), Buffer.from(storedState))
  if (!stateMatches) return fail("state_mismatch")

  try {
    await completeGoogleCalendarConnection({
      userId: session.id,
      code: params.get("code") ?? "",
      redirectUri: getGoogleRedirectUri(request),
    })
  } catch (error) {
    console.error(
      "[google-calendar] callback exchange failed",
      error instanceof GoogleOAuthError ? error.code : error instanceof Error ? error.message : error
    )
    if (error instanceof GoogleOAuthError && error.code === "calendar_scope_missing") {
      return fail("calendar_scope_missing")
    }
    return fail("exchange_failed")
  }

  try {
    const result = await reconcileUserTaskCalendar(session.id)
    if (result.failed > 0) {
      console.error("[google-calendar] initial sync completed with errors", {
        userId: session.id,
        failed: result.failed,
      })
    }
  } catch (error) {
    // Подключение уже сохранено; синхронизация повторится при следующей правке задач.
    console.error(
      "[google-calendar] initial sync failed",
      error instanceof Error ? error.message : error
    )
  }

  return clearState(NextResponse.redirect(new URL("/calendar?google=connected", origin)))
}
