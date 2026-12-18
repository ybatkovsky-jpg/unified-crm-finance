/**
 * Минимальный OAuth 2.0 клиент Google (без внешних SDK).
 * Обмен кода, обновление access token, userinfo и отзыв токена.
 */

import { GOOGLE_CALENDAR_SCOPES, getGoogleOAuthCredentials } from "./config"

const AUTHORIZATION_URL = "https://accounts.google.com/o/oauth2/v2/auth"
const TOKEN_URL = "https://oauth2.googleapis.com/token"
const USERINFO_URL = "https://openidconnect.googleapis.com/v1/userinfo"
const REVOKE_URL = "https://oauth2.googleapis.com/revoke"
const HTTP_TIMEOUT_MS = 10_000

export class GoogleOAuthError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status = 0) {
    super(message)
    this.name = "GoogleOAuthError"
    this.code = code
    this.status = status
  }
}

export interface GoogleTokenResponse {
  access_token: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  token_type?: string
}

export interface GoogleUserInfo {
  sub: string
  email: string
  name?: string
}

export function buildGoogleAuthorizationUrl(input: {
  clientId: string
  redirectUri: string
  state: string
}): string {
  const url = new URL(AUTHORIZATION_URL)
  url.searchParams.set("client_id", input.clientId)
  url.searchParams.set("redirect_uri", input.redirectUri)
  url.searchParams.set("response_type", "code")
  url.searchParams.set("scope", GOOGLE_CALENDAR_SCOPES.join(" "))
  url.searchParams.set("access_type", "offline")
  url.searchParams.set("prompt", "consent")
  url.searchParams.set("include_granted_scopes", "true")
  url.searchParams.set("state", input.state)
  return url.toString()
}

async function tokenRequest(params: Record<string, string>): Promise<GoogleTokenResponse> {
  let response: Response
  try {
    response = await fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(params).toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw new GoogleOAuthError(
      "network_error",
      error instanceof Error ? error.message : "Google token endpoint is unavailable"
    )
  }
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (!response.ok || typeof json.access_token !== "string") {
    const code = typeof json.error === "string" ? json.error : "token_request_failed"
    const description =
      typeof json.error_description === "string" ? json.error_description : `HTTP ${response.status}`
    throw new GoogleOAuthError(code, description, response.status)
  }
  return json as unknown as GoogleTokenResponse
}

export async function exchangeGoogleCode(input: {
  code: string
  redirectUri: string
}): Promise<GoogleTokenResponse> {
  const { clientId, clientSecret } = getGoogleOAuthCredentials()
  return tokenRequest({
    code: input.code,
    client_id: clientId,
    client_secret: clientSecret,
    redirect_uri: input.redirectUri,
    grant_type: "authorization_code",
  })
}

export async function refreshGoogleAccessToken(refreshToken: string): Promise<GoogleTokenResponse> {
  const { clientId, clientSecret } = getGoogleOAuthCredentials()
  return tokenRequest({
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
    grant_type: "refresh_token",
  })
}

export async function fetchGoogleUserInfo(accessToken: string): Promise<GoogleUserInfo> {
  let response: Response
  try {
    response = await fetch(USERINFO_URL, {
      headers: { Authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch (error) {
    throw new GoogleOAuthError(
      "network_error",
      error instanceof Error ? error.message : "Google userinfo endpoint is unavailable"
    )
  }
  if (!response.ok) {
    throw new GoogleOAuthError("userinfo_failed", `HTTP ${response.status}`, response.status)
  }
  const json = (await response.json().catch(() => ({}))) as Record<string, unknown>
  if (typeof json.sub !== "string" || typeof json.email !== "string") {
    throw new GoogleOAuthError("userinfo_failed", "Invalid userinfo response", response.status)
  }
  return {
    sub: json.sub,
    email: json.email,
    name: typeof json.name === "string" ? json.name : undefined,
  }
}

/** Отзыв токена best-effort: ошибки не должны мешать отключению интеграции. */
export async function revokeGoogleToken(token: string): Promise<void> {
  try {
    await fetch(`${REVOKE_URL}?token=${encodeURIComponent(token)}`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      cache: "no-store",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
    })
  } catch {
    // revoke — необязательный шаг: локальную запись всё равно удаляем
  }
}
