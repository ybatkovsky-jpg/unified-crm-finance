/**
 * Вложения сделки: справочник видов документов и общие (клиент+сервер) хелперы.
 *
 * Один и тот же файл можно прикрепить с любым названием; вид выбирает
 * пользователь (КП, договор, акт, проект, чертежи, спецификация, другое).
 */

export const DEAL_ATTACHMENT_KINDS = [
  { code: 'offer', label: 'Коммерческое предложение (КП)' },
  { code: 'contract', label: 'Договор' },
  { code: 'act', label: 'Акт выполненных работ' },
  { code: 'project', label: 'Проект' },
  { code: 'drawing', label: 'Чертежи' },
  { code: 'specification', label: 'Спецификация' },
  { code: 'other', label: 'Другое' },
] as const

export type DealAttachmentKind = (typeof DEAL_ATTACHMENT_KINDS)[number]['code']

const DEAL_ATTACHMENT_KIND_CODES = new Set<string>(DEAL_ATTACHMENT_KINDS.map((kind) => kind.code))

export function isDealAttachmentKind(value: unknown): value is DealAttachmentKind {
  return typeof value === 'string' && DEAL_ATTACHMENT_KIND_CODES.has(value)
}

export function dealAttachmentKindLabel(kind: string): string {
  return DEAL_ATTACHMENT_KINDS.find((item) => item.code === kind)?.label ?? 'Другое'
}

export const DEAL_ATTACHMENT_NAME_MAX_LENGTH = 200

/**
 * Название вложения задаёт пользователь. Пустое значение заменяем именем
 * загруженного файла, длинные названия обрезаем, переводы строк убираем.
 */
export function normalizeDealAttachmentName(value: unknown, fallback: string): string {
  const clean = (raw: unknown): string =>
    typeof raw === 'string' ? raw.replace(/\s+/g, ' ').trim().slice(0, DEAL_ATTACHMENT_NAME_MAX_LENGTH) : ''
  return clean(value) || clean(fallback) || 'Файл'
}

/**
 * В браузере предпросмотр отдаём только для безопасных типов. Всё остальное
 * (включая SVG/HTML) сохраняем как application/octet-stream — файл можно
 * скачать, но нельзя исполнить как страницу.
 */
const PREVIEWABLE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/bmp',
  'image/tiff',
  'application/pdf',
  'text/plain',
  'text/csv',
  'application/json',
])

export function safeDealAttachmentMime(mimeType: string | null | undefined): string {
  const mime = (mimeType ?? '').split(';')[0].trim().toLowerCase()
  return PREVIEWABLE_MIME_TYPES.has(mime) ? mime : 'application/octet-stream'
}

const RISKY_FILE_EXTENSIONS = new Set([
  '.svg',
  '.svgz',
  '.html',
  '.htm',
  '.xhtml',
  '.xml',
  '.js',
  '.mjs',
  '.cjs',
])

/**
 * Расширение для ключа хранения. Локальное скачивание определяет Content-Type
 * по расширению ключа, поэтому активные форматы заменяем на .bin.
 */
export function safeDealAttachmentExtension(fileName: string): string {
  const match = /\.[A-Za-z0-9]{1,10}$/.exec(fileName.trim())
  const ext = (match?.[0] ?? '').toLowerCase()
  if (!ext) return ''
  return RISKY_FILE_EXTENSIONS.has(ext) ? '.bin' : ext
}
