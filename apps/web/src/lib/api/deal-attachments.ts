/**
 * Deal Attachments API Client — «Файлы и документы» сделки.
 */

import type { ApiResponse, DealAttachmentData, FileEntityData } from './types'
import { parseApiError, parseJson } from './shared'

const BASE = '/api'

async function readData<T>(response: Response): Promise<T> {
  if (!response.ok) return parseApiError(response)
  const json = await parseJson<ApiResponse<T>>(response)
  return json.data
}

export async function getDealAttachments(dealId: string): Promise<DealAttachmentData[]> {
  const response = await fetch(`${BASE}/deals/${dealId}/attachments`, {
    headers: { 'Content-Type': 'application/json' },
  })
  return readData<DealAttachmentData[]>(response)
}

export interface UploadDealAttachmentInput {
  file: File
  kind: string
  name?: string
}

export async function uploadDealAttachment(
  dealId: string,
  input: UploadDealAttachmentInput
): Promise<DealAttachmentData> {
  const formData = new FormData()
  formData.append('file', input.file)
  formData.append('kind', input.kind)
  if (input.name?.trim()) formData.append('name', input.name.trim())

  const response = await fetch(`${BASE}/deals/${dealId}/attachments`, {
    method: 'POST',
    body: formData,
  })
  return readData<DealAttachmentData>(response)
}

export interface DealAttachmentFileLink {
  file: FileEntityData
  downloadUrl: string
  expiresIn: number
}

export async function getDealAttachmentFile(
  dealId: string,
  attachmentId: string
): Promise<DealAttachmentFileLink> {
  const response = await fetch(`${BASE}/deals/${dealId}/attachments/${attachmentId}`, {
    headers: { 'Content-Type': 'application/json' },
  })
  return readData<DealAttachmentFileLink>(response)
}

export interface UpdateDealAttachmentInput {
  name?: string
  kind?: string
}

export async function updateDealAttachment(
  dealId: string,
  attachmentId: string,
  input: UpdateDealAttachmentInput
): Promise<DealAttachmentData> {
  const response = await fetch(`${BASE}/deals/${dealId}/attachments/${attachmentId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  })
  return readData<DealAttachmentData>(response)
}

export async function deleteDealAttachment(dealId: string, attachmentId: string): Promise<void> {
  const response = await fetch(`${BASE}/deals/${dealId}/attachments/${attachmentId}`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
  })
  if (!response.ok) return parseApiError(response)
}
