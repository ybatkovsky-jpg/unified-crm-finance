import { describe, expect, it } from 'vitest'
import {
  DEAL_ATTACHMENT_KINDS,
  DEAL_ATTACHMENT_NAME_MAX_LENGTH,
  dealAttachmentKindLabel,
  isDealAttachmentKind,
  normalizeDealAttachmentName,
  safeDealAttachmentExtension,
  safeDealAttachmentMime,
} from '@/lib/deal-attachments'

describe('deal-attachments: справочник видов документов', () => {
  it('содержит КП, акт, проект, чертежи и «Другое»', () => {
    const codes = DEAL_ATTACHMENT_KINDS.map((kind) => kind.code)
    expect(codes).toEqual(expect.arrayContaining(['offer', 'act', 'project', 'drawing', 'contract', 'other']))
    expect(new Set(codes).size).toBe(codes.length)
  })

  it('проверяет код вида и отдаёт русскую подпись', () => {
    expect(isDealAttachmentKind('offer')).toBe(true)
    expect(isDealAttachmentKind('exe')).toBe(false)
    expect(isDealAttachmentKind(null)).toBe(false)
    expect(dealAttachmentKindLabel('act')).toBe('Акт выполненных работ')
    expect(dealAttachmentKindLabel('unknown')).toBe('Другое')
  })
})

describe('deal-attachments: ручное название', () => {
  it('обрезает пробелы, убирает переводы строк и ограничивает длину', () => {
    expect(normalizeDealAttachmentName('  Акт   выполненных\nработ  ', 'file.pdf')).toBe('Акт выполненных работ')
    expect(normalizeDealAttachmentName('x'.repeat(500), 'file.pdf')).toHaveLength(DEAL_ATTACHMENT_NAME_MAX_LENGTH)
  })

  it('пустое название заменяет именем файла', () => {
    expect(normalizeDealAttachmentName('   ', ' dogovor.pdf ')).toBe('dogovor.pdf')
    expect(normalizeDealAttachmentName(undefined, '')).toBe('Файл')
  })
})

describe('deal-attachments: безопасная отдача файлов', () => {
  it('оставляет безопасные MIME для предпросмотра, остальные считает octet-stream', () => {
    expect(safeDealAttachmentMime('application/pdf')).toBe('application/pdf')
    expect(safeDealAttachmentMime('image/png')).toBe('image/png')
    expect(safeDealAttachmentMime('image/svg+xml')).toBe('application/octet-stream')
    expect(safeDealAttachmentMime('text/html')).toBe('application/octet-stream')
    expect(safeDealAttachmentMime('application/x-msdownload')).toBe('application/octet-stream')
    expect(safeDealAttachmentMime(null)).toBe('application/octet-stream')
  })

  it('активные расширения заменяет на .bin, обычные сохраняет', () => {
    expect(safeDealAttachmentExtension('file.PDF')).toBe('.pdf')
    expect(safeDealAttachmentExtension('drawing.dwg')).toBe('.dwg')
    expect(safeDealAttachmentExtension('page.svg')).toBe('.bin')
    expect(safeDealAttachmentExtension('page.HTML')).toBe('.bin')
    expect(safeDealAttachmentExtension('archive.zip')).toBe('.zip')
    expect(safeDealAttachmentExtension('no-extension')).toBe('')
  })
})
