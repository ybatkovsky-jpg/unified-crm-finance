/**
 * In-memory rate limiter for auth endpoints.
 *
 * Простой ratelimit без внешних зависимостей (Redis не требуется).
 * Хранит счётчики в Map с автоочисткой каждые 60 секунд.
 */

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const store = new Map<string, RateLimitEntry>();

// Автоочистка каждые 60 секунд
const CLEANUP_INTERVAL = 60_000;
let cleanupTimer: ReturnType<typeof setInterval> | null = null;

function ensureCleanup(): void {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store) {
      if (now >= entry.resetAt) {
        store.delete(key);
      }
    }
    // Останавливаем таймер если хранилище пустое
    if (store.size === 0 && cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
  }, CLEANUP_INTERVAL);
}

/**
 * Проверяет, не превышен ли лимит запросов для данного ключа.
 *
 * @param key — уникальный идентификатор (например, IP-адрес)
 * @param maxRequests — максимальное количество запросов в окне
 * @param windowMs — размер окна в миллисекундах (по умолчанию 60 секунд)
 * @returns { allowed: boolean; remaining: number; resetAt: number }
 */
export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number = 60_000,
): { allowed: boolean; remaining: number; resetAt: number } {
  ensureCleanup();

  const now = Date.now();
  const entry = store.get(key);

  // Новое окно или первый запрос
  if (!entry || now >= entry.resetAt) {
    const resetAt = now + windowMs;
    store.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: maxRequests - 1, resetAt };
  }

  // В пределах окна
  entry.count++;
  if (entry.count > maxRequests) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }

  return { allowed: true, remaining: maxRequests - entry.count, resetAt: entry.resetAt };
}

/**
 * Возвращает идентификатор клиента для rate-limit.
 *
 * Доверять можно только заголовку, который перезаписывает или дополняет
 * доверенный прокси. Имя такого заголовка задаётся явно через
 * TRUSTED_PROXY_CLIENT_IP_HEADER (например, x-real-ip). Без этой настройки
 * произвольные X-Forwarded-For / X-Real-IP игнорируются, и все клиенты
 * учитываются в общем ведре — это безопаснее обхода лимита поддельным
 * заголовком. Из списка берётся крайнее правое значение (его добавляет
 * ближайший доверенный прокси), а не подконтрольное клиенту левое.
 */
export function getClientIP(request: Request): string {
  const header = process.env.TRUSTED_PROXY_CLIENT_IP_HEADER?.trim().toLowerCase();
  if (!header) return 'untrusted';
  const raw = request.headers.get(header);
  if (!raw) return 'untrusted';
  const candidate = raw.split(',').map(part => part.trim()).filter(Boolean).at(-1) ?? '';
  if (!/^[0-9a-fA-F:.]{2,64}$/.test(candidate)) return 'untrusted';
  return candidate;
}
