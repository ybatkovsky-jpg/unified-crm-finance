/**
 * GET /api/integrations/google/connect — редирект на OAuth согласие Google.
 * state хранится в HttpOnly cookie, привязанной к пути callback (CSRF-защита).
 */

import { randomBytes } from "node:crypto"
import { NextRequest, NextResponse } from "next/server"
import { getSession } from "@/lib/auth/session"
import { sessionCookieOptions } from "@/lib/auth/cookies"
import {
  GOOGLE_OAUTH_STATE_COOKIE,
  GoogleCalendarNotConfiguredError,
  getConfiguredPublicOrigin,
  getGoogleOAuthCredentials,
  getGoogleRedirectUri,
} from "@/lib/google-calendar/config"
import { buildGoogleAuthorizationUrl } from "@/lib/google-calendar/oauth"

export const dynamic = "force-dynamic"

export async function GET(request: NextRequest): Promise<NextResponse> {
  const session = await getSession()
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 })

  try {
    const { clientId } = getGoogleOAuthCredentials()
    const redirectUri = getGoogleRedirectUri(request)
    const state = randomBytes(32).toString("base64url")
    const authorizationUrl = buildGoogleAuthorizationUrl({ clientId, redirectUri, state })
    const response = NextResponse.redirect(authorizationUrl)
    response.cookies.set(GOOGLE_OAUTH_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: "lax",
      secure: sessionCookieOptions.secure,
      path: "/api/integrations/google",
      maxAge: 10 * 60,
    })
    return response
  } catch (error) {
    console.error(
      "[google-calendar] connect failed",
      error instanceof Error ? error.message : error
    )
    const origin = getConfiguredPublicOrigin()
    if (!origin) {
      return NextResponse.json({ error: "Google Календарь не настроен (APP_URL)." }, { status: 503 })
    }
    const reason =
      error instanceof GoogleCalendarNotConfiguredError ? "not_configured" : "connect_failed"
    return NextResponse.redirect(new URL(`/calendar/sync?google=error&reason=${reason}`, origin))
  }
}
