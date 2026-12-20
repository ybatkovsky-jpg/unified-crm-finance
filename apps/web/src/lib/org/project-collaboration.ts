export function canContribute(manage: boolean, role?: string) {
  return manage || role === 'lead' || role === 'executor'
}
export function messageText(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 4000) return null
  return value.trim()
}
export function documentName(value: string) {
  return value.replace(/[\\/\u0000-\u001f\u007f]/g, '_').trim().slice(0, 180) || 'document'
}
export const MAX_PROJECT_DOCUMENT_BYTES = 10 * 1024 * 1024
