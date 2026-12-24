import type { Prisma } from '@prisma/client'
import { prisma } from './prisma'
import { freshProductionActor } from './production-lifecycle'
import { productionActionScope } from '@/lib/auth/production-actions'
import { assertCancellableProductionStatus, assertCancellationReplay, ProductionCancellationError, type ProductionCancellationCommand } from './production-cancellation-policy'
import { hasPositiveProductionWip } from './workshop-wip'

type Tx = Prisma.TransactionClient
export interface CancelProductionInput {
  productionId: string
  actorId: string
  command: ProductionCancellationCommand
}
export interface ProductionCancellationHistoryInput {
  productionId: string
  projectId: string
  actorId: string
  operation: 'cancel'
}
export interface ProductionCancellationOutboxInput extends ProductionCancellationHistoryInput {
  eventKey: string
}
export interface ProductionCancellationDependencies {
  lockFinancialWriter(tx: Tx): Promise<void>
  setHistoryContext(tx: Tx, input: ProductionCancellationHistoryInput): Promise<void>
  enqueueOutbox(tx: Tx, input: ProductionCancellationOutboxInput): Promise<string>
  processOutbox(outboxId: string): Promise<unknown>
}
interface CancellationRecord {
  productionId: string
  actorId: string
  reason: string
  previousStatus: string
  idempotencyKey: string
  createdAt: Date
}
export interface ProductionCancellationResult {
  productionId: string
  status: 'cancelled'
  cancellation: Omit<CancellationRecord, 'idempotencyKey'>
  replayed: boolean
}
interface LockedProduction {
  id: string
  projectId: string
  status: string
  deletedAt: Date | null
}
interface LockedProject {
  id: string
  status: string
  deletedAt: Date | null
}
function toResult(record: CancellationRecord, replayed: boolean): ProductionCancellationResult {
  const { productionId, actorId, reason, previousStatus, createdAt } = record
  return { productionId, status: 'cancelled', cancellation: { productionId, actorId, reason, previousStatus, createdAt }, replayed }
}
async function cancelTx(tx: Tx, input: CancelProductionInput, deps: ProductionCancellationDependencies) {
  const { productionId, actorId, command } = input
  const actor=await freshProductionActor(tx,actorId)
  if (productionActionScope(actor.roleCodes,'cancel')==='none') throw new ProductionCancellationError(403, 'Недостаточно полномочий для отмены наряда.')
  await deps.lockFinancialWriter(tx)
  const key = JSON.stringify(['production-cancellation', actorId, command.idempotencyKey])
  await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtextextended(${key}::text,0::bigint))`
  const [production] = await tx.$queryRaw<LockedProduction[]>`
    SELECT id,"projectId",status,"deletedAt" FROM "Production" WHERE id=${productionId} FOR UPDATE
  `
  if (!production || production.deletedAt) throw new ProductionCancellationError(404, 'Производственный наряд не найден.')
  const [project] = await tx.$queryRaw<LockedProject[]>`
    SELECT id,status,"deletedAt" FROM "Project" WHERE id=${production.projectId} FOR UPDATE
  `
  if (!project || project.deletedAt) throw new ProductionCancellationError(404, 'Производственный наряд не найден.')
  const existing = await tx.productionCancellation.findUnique({where:{productionId}})
  if (existing) {
    if (production.status !== 'cancelled') throw new Error('Production cancellation integrity violation')
    assertCancellationReplay(existing, productionId, actorId, command)
    return { response: toResult(existing,true), outboxId: null }
  }
  const used = await tx.productionCancellation.findUnique({where:{actorId_idempotencyKey:{actorId,idempotencyKey:command.idempotencyKey}}})
  if (used) throw new ProductionCancellationError(409,'Ключ отмены уже использован.')
  if (project.status === 'completed') throw new ProductionCancellationError(409,'Нельзя отменить наряд закрытого заказа.')
  if (await hasPositiveProductionWip(tx, productionId)) throw new ProductionCancellationError(409,'Нельзя отменить наряд с положительным НЗП: сначала оформите возврат или списание материалов.')
  assertCancellableProductionStatus(production.status)
  const context = { productionId, projectId: production.projectId, actorId, operation: 'cancel' as const }
  await deps.setHistoryContext(tx, context)
  const record = await tx.productionCancellation.create({data:{
    productionId, actorId, reason:command.reason, previousStatus:production.status, idempotencyKey:command.idempotencyKey
  }})
  await tx.production.update({where:{id:productionId},data:{status:'cancelled',updatedAt:new Date()}})
  const outboxId = await deps.enqueueOutbox(tx,{...context,eventKey:`production-cancelled:${productionId}`})
  if (!outboxId) throw new Error('Production cancellation outbox was not created')
  return {response:toResult(record,false),outboxId}
}
export async function cancelProduction(input: CancelProductionInput, deps: ProductionCancellationDependencies): Promise<ProductionCancellationResult> {
  const result = await prisma.$transaction(tx => cancelTx(tx as unknown as Tx,input,deps),{isolationLevel:'ReadCommitted',maxWait:10000,timeout:20000}).catch(error => {
    if (error && typeof error === 'object' && error.code === 'P2002') throw new ProductionCancellationError(409,'Конфликт повторной команды отмены.')
    throw error
  })
  if (result.outboxId) {
    try { await deps.processOutbox(result.outboxId) }
    catch { console.error('[production-cancellation] committed event pending',{productionId:input.productionId,outboxId:result.outboxId}) }
  }
  return result.response
}
