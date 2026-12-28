/**
 * Доверенный origin и защита от CSRF (CRM-REL-03-FIX-03).
 *
 * Единственный доверенный origin задаётся явно через APP_URL. Заголовки
 * X-Forwarded-Host / X-Forwarded-Proto / Host не используются для определения
 * доверенного origin. SameSite=Lax остаётся дополнительным уровнем защиты.
 */
import { SESSION_COOKIE } from './cookies'

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])

/** Нормализует абсолютный http(s) origin; при некорректном значении — null. */
export function normalizeOrigin(value: string | null | undefined): string | null {
  const raw = value?.trim()
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    if (url.username || url.password) return null
    return url.origin
  } catch {
    return null
  }
}

/** Явно настроенный доверенный origin приложения (APP_URL). */
export function trustedAppOrigin(): string | null {
  return normalizeOrigin(process.env.APP_URL)
}

function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production'
}

function hasSessionCookie(request: Request): boolean {
  const raw = request.headers.get('cookie')
  if (!raw) return false
  return raw.split(';').some((part) => part.split('=')[0]?.trim() === SESSION_COOKIE)
}

/**
 * Проверка происхождения изменяющего запроса (POST/PUT/PATCH/DELETE).
 * Возвращает код отказа либо null, если запрос допустим.
 *
 * - Origin присутствует: должен совпадать с явно настроенным APP_URL.
 * - Sec-Fetch-Site присутствует: допустимы только same-origin / none.
 * - Браузерный запрос (есть Origin или Sec-Fetch-Site) при незаданном APP_URL
 *   в production отклоняется (fail-closed).
 * - Не-браузерный клиент (нет ни Origin, ни Sec-Fetch-Site) не подвержен CSRF
 *   и пропускается (серверные интеграции/скрипты с собственной авторизацией).
 */
export function stateChangingOriginDenied(request: Request): string | null {
  const method = request.method.toUpperCase()
  if (SAFE_METHODS.has(method)) return null
  const originHeader = request.headers.get('origin')
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase() ?? null
  const trusted = trustedAppOrigin()
  const browserSignalled = originHeader !== null || fetchSite !== null
  if (!trusted) {
    // Явно настроенный APP_URL обязателен для любого браузерного изменяющего
    // запроса; иначе браузерные login/logout/мутации отклоняются (fail-closed).
    if (browserSignalled) return 'trusted-origin-not-configured'
    if (hasSessionCookie(request)) return 'untrusted-referer'
    return null
  }
  if (originHeader !== null) {
    const origin = normalizeOrigin(originHeader)
    if (!origin || origin !== trusted) return 'untrusted-origin'
  }
  if (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none') {
    return 'untrusted-site'
  }
  // R3-FINAL-01: a cookie-authenticated mutation without Origin and Sec-Fetch-Site
  // must still prove its origin via a trusted Referer (CSRF token is not used).
  if (originHeader === null && fetchSite === null && hasSessionCookie(request)) {
    const refererOrigin = normalizeOrigin(request.headers.get('referer'))
    if (!trusted || !refererOrigin || refererOrigin !== trusted) return 'untrusted-referer'
  }
  return null
}

/**
 * Разрешшены ли ленивые идемпотентные записи при GET-чтении (напоминания,
 * инстансы повторяющихся задач, этапы оплаты по умолчанию).
 *
 * Обычное чтение из самого приложения (same-origin) и не-браузерные клиенты
 * сохраняют прежнее поведение; межсайтовые переходы/запросы (Sec-Fetch-Site:
 * cross-site/same-site или чужой Origin) бизнес-состояние не изменяют.
 */
export function mayRunLazyReadWrites(request: Request): boolean {
  const method = request.method.toUpperCase()
  // R3-FINAL-02: GET only — HEAD must never trigger business-state writes.
  if (method !== 'GET') return false
  const fetchSite = request.headers.get('sec-fetch-site')?.trim().toLowerCase() ?? null
  if (fetchSite !== null && fetchSite !== 'same-origin' && fetchSite !== 'none') return false
  const originHeader = request.headers.get('origin')
  const trusted = trustedAppOrigin()
  if (originHeader !== null) {
    const origin = normalizeOrigin(originHeader)
    if (!origin) return false
    if (!trusted) {
      if (isProductionRuntime()) return false
    } else if (origin !== trusted) {
      return false
    }
  }
  if (isProductionRuntime() && fetchSite !== null && !trusted) return false
  return true
}
