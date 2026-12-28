/**
 * Server-side pilot scope switches (CRM-REL-03-FIX-01).
 *
 * Missing or malformed value means the module is DISABLED. Only the exact
 * enabled values (`1` or `true`, case-insensitive, trimmed) enable a module.
 * These flags guard pages, API routes, direct server operations and background
 * assignments; they never weaken authorization of the enabled modules.
 */
export const PILOT_CLAIMS_FLAG = 'CRM_PILOT_CLAIMS_ENABLED'
export const PILOT_LEARNING_FLAG = 'CRM_PILOT_LEARNING_ENABLED'

const ENABLED_VALUES = new Set(['1', 'true'])

function readPilotFlag(name: string): boolean {
  const raw = process.env[name]
  if (typeof raw !== 'string') return false
  return ENABLED_VALUES.has(raw.trim().toLowerCase())
}

/** Рекламации и их финансовое исполнение (исключены из первого пилота). */
export function claimsModuleEnabled(): boolean {
  return readPilotFlag(PILOT_CLAIMS_FLAG)
}

/** Обучение / обязательное LMS (выключено до утверждения программ и регламентов). */
export function learningModuleEnabled(): boolean {
  return readPilotFlag(PILOT_LEARNING_FLAG)
}
