/**
 * Единая серверная парольная политика (CRM-REL-03-FIX-02).
 *
 * Применяется к новым и изменяемым паролям в управлении пользователями и при
 * инициализации пилота. Не блокирует вход существующих пользователей со
 * старыми паролями (их смена выполняется контролируемо до пилота).
 */
export const PASSWORD_MIN_CHARS = 15
export const PASSWORD_MAX_BYTES = 72

/** Количество символов (Unicode code points), а не UTF-16 единиц. */
export function passwordCharLength(password: string): number {
  return Array.from(password).length
}

/** Длина в UTF-8 байтах — bcrypt не должен молча усекать пароль. */
export function passwordByteLength(password: string): number {
  return new TextEncoder().encode(password).length
}

/**
 * Возвращает текст ошибки для неприемлемого пароля либо null, если пароль
 * соответствует политике. Пустая строка не является валидным паролем; при
 * редактировании пользователя пустое поле означает «не менять пароль» и
 * обрабатывается вызывающим кодом отдельно.
 */
export function passwordPolicyError(password: unknown): string | null {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Введите пароль.'
  }
  if (passwordCharLength(password) < PASSWORD_MIN_CHARS) {
    return `Пароль должен содержать не менее ${PASSWORD_MIN_CHARS} символов.`
  }
  if (passwordByteLength(password) > PASSWORD_MAX_BYTES) {
    return `Пароль не должен превышать ${PASSWORD_MAX_BYTES} байта UTF-8.`
  }
  return null
}
