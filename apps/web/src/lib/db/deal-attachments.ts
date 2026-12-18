/**
 * DealAttachmentRepository — вложения сделки (Файлы и документы).
 *
 * FileEntity отвечает за сам файл в хранилище, DealAttachment — за связь
 * со сделкой, вид документа (kind) и пользовательское название (name).
 */

import { randomUUID } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'

export const DEAL_ATTACHMENT_INCLUDE = {
  File: true,
  User: { select: { id: true, name: true, email: true } },
} satisfies Prisma.DealAttachmentInclude

export type DealAttachmentWithRelations = Prisma.DealAttachmentGetPayload<{
  include: typeof DEAL_ATTACHMENT_INCLUDE
}>

/** Prisma-строка → DTO для API/клиента (File → file, User → uploader). */
export function toDealAttachmentDto(row: DealAttachmentWithRelations) {
  const { File, User, ...rest } = row
  return { ...rest, file: File, uploader: User ?? null }
}

export interface CreateDealAttachmentInput {
  dealId: string
  kind: string
  name: string
  uploadedBy: string
  file: {
    fileName: string
    storageKey: string
    mimeType: string
    size: number
    bucket: string
  }
}

export class DealAttachmentRepository {
  async list(dealId: string): Promise<DealAttachmentWithRelations[]> {
    return prisma.dealAttachment.findMany({
      where: { dealId },
      include: DEAL_ATTACHMENT_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    })
  }

  async findById(dealId: string, id: string): Promise<DealAttachmentWithRelations | null> {
    return prisma.dealAttachment.findFirst({
      where: { id, dealId },
      include: DEAL_ATTACHMENT_INCLUDE,
    })
  }

  async createWithFile(input: CreateDealAttachmentInput): Promise<DealAttachmentWithRelations> {
    const now = new Date()
    return prisma.$transaction(async (tx) => {
      const file = await tx.fileEntity.create({
        data: {
          id: randomUUID(),
          fileName: input.file.fileName,
          storageKey: input.file.storageKey,
          mimeType: input.file.mimeType,
          size: input.file.size,
          bucket: input.file.bucket,
          uploadedBy: input.uploadedBy,
        },
      })
      return tx.dealAttachment.create({
        data: {
          id: randomUUID(),
          dealId: input.dealId,
          fileId: file.id,
          kind: input.kind,
          name: input.name,
          uploadedBy: input.uploadedBy,
          updatedAt: now,
        },
        include: DEAL_ATTACHMENT_INCLUDE,
      })
    })
  }

  async update(
    id: string,
    data: { kind?: string; name?: string }
  ): Promise<DealAttachmentWithRelations> {
    return prisma.dealAttachment.update({
      where: { id },
      data: { ...data, updatedAt: new Date() },
      include: DEAL_ATTACHMENT_INCLUDE,
    })
  }

  /**
   * Удаляет вложение вместе с записью FileEntity. Возвращает ключ хранения,
   * чтобы вызывающий код мог удалить сам файл из S3/локального хранилища.
   */
  async removeWithFile(id: string): Promise<{ storageKey: string }> {
    return prisma.$transaction(async (tx) => {
      const attachment = await tx.dealAttachment.findUnique({
        where: { id },
        include: { File: { select: { id: true, storageKey: true } } },
      })
      if (!attachment) throw new Error(`DealAttachment ${id} not found`)
      await tx.dealAttachment.delete({ where: { id } })
      await tx.fileEntity.delete({ where: { id: attachment.File.id } })
      return { storageKey: attachment.File.storageKey }
    })
  }
}

export const dealAttachments = new DealAttachmentRepository()
