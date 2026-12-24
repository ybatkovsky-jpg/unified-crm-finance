import { productionContext } from './production-history'
import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, Production } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockFinancialWriter } from './financial-lock-order'
import { lockProjectRow, assertOpenOrder } from './project-open'
import { STANDARD_PRODUCTION_STAGES } from './production'
import { syncDealWorkflow } from './deal-workflow'

export const PRODUCTION_CREATE_OPERATION = 'production:create'
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_-]{16,128}$/
const OUTBOX_LEASE_MS = 5 * 60 * 1000

export type ProductionCreationCommand = {
  title: string | null
  partnerId: string | null
  materialMode: string
  type: string | null
  notes: string | null
  plannedStartDate: Date | null
  plannedEndDate: Date | null
}

export function validateProductionIdempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !value) throw new ValidationError('idempotencyKey is required.')
  if (!IDEMPOTENCY_KEY_RE.test(value)) throw new ValidationError('Некорректный ключ идемпотентности.')
  return value
}

/** Canonical hash of only validated semantic command fields + project. */
export function productionCreationHash(projectId: string, cmd: ProductionCreationCommand): string {
  return createHash('sha256').update(JSON.stringify({
    projectId, title: cmd.title, partnerId: cmd.partnerId, materialMode: cmd.materialMode,
    type: cmd.type, notes: cmd.notes,
    plannedStartDate: cmd.plannedStartDate?.toISOString() ?? null,
    plannedEndDate: cmd.plannedEndDate?.toISOString() ?? null,
  })).digest('hex')
}

const productionInclude = { Counterparty: true, ProductionStage: { orderBy: { order: 'asc' as const } } }

async function replay(tx: Prisma.TransactionClient, record: { requestHash: string; productionId: string | null }, hash: string) {
  if (record.requestHash !== hash) throw new ConflictError('Ключ идемпотентности уже использован с другим содержимым запроса.')
  if (!record.productionId) throw new ConflictError('Результат операции с этим ключом не найден.')
  const production = await tx.production.findUnique({ where: { id: record.productionId }, include: productionInclude })
  if (!production) throw new ConflictError('Результат операции с этим ключом не найден.')
  if (production.deletedAt) throw new ConflictError('Наряд с этим ключом был удалён; повтор не создаёт новый наряд.')
  const outbox = await tx.productionWorkflowOutbox.findFirst({ where: { productionId: production.id, operation: 'production:created' }, orderBy: { createdAt: 'asc' } })
  return { production, replayed: true, outboxId: outbox?.id ?? null }
}

/** Validate only new creations, after authorization and replay lookup. */
export async function validateNewProductionPartner(tx: Pick<Prisma.TransactionClient, 'counterparty'>, partnerId: string | null) {
  if (partnerId === null) return
  if (!partnerId.trim() || partnerId !== partnerId.trim()) throw new ValidationError('Некорректный партнёр.')
  if (!await tx.counterparty.findFirst({ where: { id: partnerId, deletedAt: null }, select: { id: true } })) {
    throw new ValidationError('Партнёр недоступен.')
  }
}

export async function createProductionIdempotent(input: {
  actorId: string
  projectId: string
  idempotencyKey: string
  command: ProductionCreationCommand
  authorizeSession?: (tx: Prisma.TransactionClient) => Promise<void>
  authorize: (tx: Prisma.TransactionClient, projectId: string) => Promise<void>
}): Promise<{ production: Awaited<ReturnType<typeof prisma.production.create>> & { deletedAt?: Date | null }; replayed: boolean; outboxId: string | null }> {
  const key = validateProductionIdempotencyKey(input.idempotencyKey)
  const hash = productionCreationHash(input.projectId, input.command)
  const run = async (tx: Prisma.TransactionClient) => {
    await input.authorizeSession?.(tx)
    await lockFinancialWriter(tx)
    await lockProjectRow(tx, input.projectId)
    // Re-check CURRENT object rights inside the transaction, after locking the
    // project row. This also covers P2002 replay paths below.
    await input.authorize(tx, input.projectId)
    // Lookup after the project lock: concurrent same-project creators serialize here.
    const record = await tx.productionOperationIdempotency.findUnique({ where: { actorId_operation_idempotencyKey: { actorId: input.actorId, operation: PRODUCTION_CREATE_OPERATION, idempotencyKey: key } } })
    if (record) return replay(tx, record, hash)
    // Only a NEW creation is gated by order status. Replay above returns an
    // already-created order even if its project was closed afterwards.
    await assertOpenOrder(tx, input.projectId)
    await validateNewProductionPartner(tx, input.command.partnerId)
    const now = new Date()
    const id = randomUUID()
    await productionContext(tx,input.actorId,'create')
    const production = await tx.production.create({ data: {
      id, projectId: input.projectId, title: input.command.title, status: 'planning',
      partnerId: input.command.partnerId, materialMode: input.command.materialMode,
      type: input.command.type, notes: input.command.notes,
      plannedStartDate: input.command.plannedStartDate, plannedEndDate: input.command.plannedEndDate,
      createdAt: now, updatedAt: now,
      ProductionStage: { create: STANDARD_PRODUCTION_STAGES.map((stage, index) => ({ ...stage, id: randomUUID(), order: index + 1, updatedAt: now })) },
    }, include: productionInclude })
    await tx.productionOperationIdempotency.create({ data: {
      id: randomUUID(), actorId: input.actorId, operation: PRODUCTION_CREATE_OPERATION,
      idempotencyKey: key, requestHash: hash, projectId: input.projectId, productionId: production.id,
    } })
    const outbox = await tx.productionWorkflowOutbox.create({ data: {
      id: randomUUID(), eventKey: `production:${production.id}:created`, operation: 'production:created',
      productionId: production.id, projectId: input.projectId, actorId: input.actorId,
    } })
    return { production, replayed: false, outboxId: outbox.id }
  }
  try {
    return await prisma.$transaction(tx => run(tx as unknown as Prisma.TransactionClient), { isolationLevel: 'ReadCommitted' })
  } catch (error) {
    if (error !== null && typeof error === 'object' && (error as { code?: unknown }).code === 'P2002') {
      const record = await prisma.productionOperationIdempotency.findUnique({ where: { actorId_operation_idempotencyKey: { actorId: input.actorId, operation: PRODUCTION_CREATE_OPERATION, idempotencyKey: key } } })
      if (record) return prisma.$transaction(async tx => {
        const client = tx as unknown as Prisma.TransactionClient
        await input.authorizeSession?.(client)
        await lockFinancialWriter(client)
        await lockProjectRow(client, input.projectId)
        await input.authorize(client, input.projectId)
        return replay(client, record, hash)
      }) as any
    }
    throw error
  }
}

export type ProductionSyncImpl = (target: { projectId: string }, actorId: string, tx: Prisma.TransactionClient) => Promise<unknown>
class OutboxLeaseLostError extends Error {}

/**
 * Durable fenced consumer. Workflow effects and marking `processed` commit in
 * ONE transaction; a crash after state changes rolls both back. An expired
 * consumer cannot overwrite a newer claim because every final write is fenced
 * by leaseToken. Backoff and expired-lease recovery are respected.
 */
export async function processProductionOutbox(eventId: string, syncImpl?: ProductionSyncImpl): Promise<{ processed: boolean; error?: string }> {
  const now = new Date()
  const event = await prisma.productionWorkflowOutbox.findUnique({ where: { id: eventId } })
  if (!event || event.status === 'processed' || event.availableAt > now) return { processed: false }
  const token = randomUUID()
  const claimed = await prisma.productionWorkflowOutbox.updateMany({
    where: { id: eventId, OR: [{ status: 'pending' }, { status: 'processing' }], availableAt: { lte: now } },
    data: { status: 'processing', attempts: { increment: 1 }, availableAt: new Date(now.getTime() + OUTBOX_LEASE_MS), leaseToken: token, lastError: null },
  })
  if (claimed.count === 0) return { processed: false }
  const active = await prisma.productionWorkflowOutbox.findUnique({ where: { id: eventId } })
  if (!active || active.status !== 'processing' || active.leaseToken !== token) return { processed: false }
  const claimedAttempts = active.attempts
  try {
    const updated = await prisma.$transaction(async tx => {
      const client = tx as unknown as Prisma.TransactionClient
      if (syncImpl) await syncImpl({ projectId: event.projectId }, event.actorId, client)
      else await syncDealWorkflow({ projectId: event.projectId }, event.actorId, client)
      const result = await client.productionWorkflowOutbox.updateMany({
        where: { id: eventId, status: 'processing', leaseToken: token },
        data: { status: 'processed', processedAt: new Date(), availableAt: new Date(), lastError: null, leaseToken: null },
      })
      if (result.count !== 1) throw new OutboxLeaseLostError('Outbox lease was lost to a newer consumer.')
      return true
    })
    return { processed: updated }
  } catch (error) {
    // Never persist raw Prisma/driver errors: they may contain SQL or data.
    const raw = error instanceof Error ? error.message : ''
    const prismaCode = error !== null && typeof error === 'object' ? (error as { code?: unknown }).code : undefined
    const safeDiagnosticCodes = new Set(['OPS03B_CONTROLLED_SYNC_FAILURE', 'OPS03B1_AFTER_EFFECTS_BEFORE_PROCESSED'])
    const message = error instanceof OutboxLeaseLostError ? 'Outbox lease lost'
      : safeDiagnosticCodes.has(raw) ? raw
      : typeof prismaCode === 'string' && /^[A-Z0-9_]+$/.test(prismaCode) ? `Workflow sync failed (${prismaCode})`
      : 'Workflow synchronization failed'
    const backoffMs = Math.min(300_000, 1000 * Math.pow(2, Math.min(10, Math.max(0, claimedAttempts - 1))))
    const pending = await prisma.productionWorkflowOutbox.updateMany({
      where: { id: eventId, status: 'processing', leaseToken: token },
      data: { status: 'pending', lastError: message, availableAt: new Date(Date.now() + backoffMs), leaseToken: null },
    })
    if (pending.count !== 1) return { processed: false, error: 'Outbox lease was lost to a newer consumer.' }
    console.error('[production-outbox] workflow sync failed; event retained for retry', { eventId, message })
    return { processed: false, error: message }
  }
}

/** Independent bounded batch runner for cron/CLI; no HTTP POST is required. */
export async function processProductionOutboxBatch(options: { limit?: number; syncImpl?: ProductionSyncImpl } = {}) {
  const limit = options.limit ?? 25
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new ValidationError('Outbox batch limit must be an integer from 1 to 100.')
  const now = new Date()
  const events = await prisma.productionWorkflowOutbox.findMany({
    where: { status: { in: ['pending', 'processing'] }, availableAt: { lte: now } },
    orderBy: [{ availableAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: limit,
  })
  let processed = 0, failed = 0, skipped = 0
  for (const event of events) {
    try {
      const result = await processProductionOutbox(event.id, options.syncImpl)
      if (result.processed) processed++
      else if (result.error) failed++
      else skipped++
    } catch {
      failed++
      console.error('[production-outbox] event processing failed', { eventId: event.id })
    }
  }
  return { selected: events.length, processed, failed, skipped }
}
