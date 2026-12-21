import { createHash, randomUUID } from 'node:crypto'
import type { Prisma, Production } from '@prisma/client'
import { prisma } from './prisma'
import { ConflictError, NotFoundError, ValidationError } from './errors'
import { lockFinancialWriter } from './financial-lock-order'
import { lockOpenOrder } from './project-open'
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

export async function createProductionIdempotent(input: {
  actorId: string
  projectId: string
  idempotencyKey: string
  command: ProductionCreationCommand
}): Promise<{ production: Awaited<ReturnType<typeof prisma.production.create>> & { deletedAt?: Date | null }; replayed: boolean; outboxId: string | null }> {
  const key = validateProductionIdempotencyKey(input.idempotencyKey)
  const hash = productionCreationHash(input.projectId, input.command)
  const run = async (tx: Prisma.TransactionClient) => {
    await lockFinancialWriter(tx)
    await lockOpenOrder(tx, input.projectId)
    // Lookup after the project lock: concurrent same-project creators serialize here.
    const record = await tx.productionOperationIdempotency.findUnique({ where: { actorId_operation_idempotencyKey: { actorId: input.actorId, operation: PRODUCTION_CREATE_OPERATION, idempotencyKey: key } } })
    if (record) return replay(tx, record, hash)
    const now = new Date()
    const id = randomUUID()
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
    if ((error as { code?: string }).code === 'P2002') {
      const record = await prisma.productionOperationIdempotency.findUnique({ where: { actorId_operation_idempotencyKey: { actorId: input.actorId, operation: PRODUCTION_CREATE_OPERATION, idempotencyKey: key } } })
      if (record) return prisma.$transaction(tx => replay(tx as unknown as Prisma.TransactionClient, record, hash)) as any
    }
    throw error
  }
}

type SyncImpl = (target: { projectId: string }, actorId: string) => Promise<unknown>

/** Durable outbox consumer. At-least-once delivery + deterministic workflow sync = idempotent effects. */
export async function processProductionOutbox(eventId: string, syncImpl: SyncImpl = syncDealWorkflow as unknown as SyncImpl): Promise<{ processed: boolean; error?: string }> {
  const now = new Date()
  const staleBefore = new Date(now.getTime() - OUTBOX_LEASE_MS)
  const event = await prisma.productionWorkflowOutbox.findUnique({ where: { id: eventId } })
  if (!event || event.status === 'processed') return { processed: false }
  const claimed = await prisma.productionWorkflowOutbox.updateMany({
    where: { id: eventId, OR: [{ status: 'pending' }, { status: 'processing', availableAt: { lte: now } }] },
    data: { status: 'processing', attempts: { increment: 1 }, availableAt: new Date(now.getTime() + OUTBOX_LEASE_MS), lastError: null },
  })
  // A concurrent consumer may hold a fresh lease. Also allow retry after a crashed
  // worker once the lease's availableAt is stale; explicit retries use pending rows.
  if (claimed.count === 0) return { processed: false }
  try {
    await syncImpl({ projectId: event.projectId }, event.actorId)
    await prisma.productionWorkflowOutbox.updateMany({ where: { id: eventId, status: 'processing' }, data: { status: 'processed', processedAt: new Date(), availableAt: new Date(), lastError: null } })
    return { processed: true }
  } catch (error) {
    const message = (error instanceof Error ? error.message : String(error)).slice(0, 1500)
    const backoffMs = Math.min(5 * 60_000, 1000 * Math.pow(2, Math.min(10, event.attempts)))
    await prisma.productionWorkflowOutbox.updateMany({ where: { id: eventId, status: 'processing' }, data: { status: 'pending', lastError: message, availableAt: new Date(Date.now() + backoffMs) } })
    console.error('[production-outbox] workflow sync failed; event retained for retry', { eventId, message })
    return { processed: false, error: message }
  }
}
