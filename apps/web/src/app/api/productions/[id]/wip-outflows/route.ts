import { NextRequest, NextResponse } from 'next/server'
import { getSession } from '@/lib/auth/session'
import { canRecordFinance, requireSectionWrite } from '@/lib/auth/permissions'
import { permitsProductionAction, productionActionScope } from '@/lib/auth/production-actions'
import { AccessError, freshProductionActor, productionError } from '@/lib/db/production-lifecycle'
import { mapErrorToResponse } from '@/lib/api/error-mapping'
import { ValidationError } from '@/lib/db/errors'
import { returnWorkshopWipToWarehouse, consumeWorkshopWip } from '@/lib/db/workshop-wip-outflow'

type Params = { params: Promise<{ id: string }> }
const KINDS = ['RETURN_TO_WAREHOUSE', 'CONSUMPTION', 'SCRAP', 'WRITE_OFF'] as const
type OutflowKind = (typeof KINDS)[number]

export async function POST(request: NextRequest, { params }: Params) {
  const session = await getSession()
  const denied = requireSectionWrite(session, 'procurement')
  if (denied) return denied
  if (!session) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  try {
    const { id: productionId } = await params
    const body = await request.json().catch(() => null)
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ValidationError('Некорректное тело команды.')
    const b = body as Record<string, unknown>
    if (typeof b.kind !== 'string' || !KINDS.includes(b.kind as OutflowKind)) throw new ValidationError('Некорректный вид движения НЗП.')
    const kind = b.kind as OutflowKind
    if (b.sourceIssueMovementId !== undefined && (typeof b.sourceIssueMovementId !== 'string' || !b.sourceIssueMovementId)) throw new ValidationError('Некорректная исходная партия НЗП.')
    if (typeof b.quantity !== 'number' || !Number.isFinite(b.quantity) || b.quantity <= 0) throw new ValidationError('Укажите положительное количество.')
    const microsNumber = Math.round(b.quantity * 1_000_000)
    if (!Number.isSafeInteger(microsNumber) || microsNumber / 1_000_000 !== b.quantity) throw new ValidationError('Количество имеет точность выше 1e-6.')
    const headerKey = request.headers.get('idempotency-key')
    const bodyKey = typeof b.idempotencyKey === 'string' ? b.idempotencyKey : undefined
    if (bodyKey !== undefined && headerKey !== null && bodyKey !== headerKey) throw new ValidationError('Противоречивый ключ идемпотентности.')
    const idempotencyKey = bodyKey ?? headerKey
    if (!idempotencyKey || !/^[A-Za-z0-9_-]{16,128}$/.test(idempotencyKey)) throw new ValidationError('Некорректный ключ идемпотентности.')
    if (b.reason !== undefined && typeof b.reason !== 'string') throw new ValidationError('Некорректная причина.')
    if (b.approvedBy !== undefined && b.approvedBy !== null && typeof b.approvedBy !== 'string') throw new ValidationError('Некорректный утвердивший.')
    if (b.approvedBy !== undefined && b.approvedBy !== null && b.approvedBy !== session.id) throw new ValidationError('Утвердивший назначается сервером; чужой идентификатор запрещён.')
    if (b.allocationId !== undefined && b.allocationId !== null && typeof b.allocationId !== 'string') throw new ValidationError('Некорректное распределение.')
    if (b.warehouseItemId !== undefined && (typeof b.warehouseItemId !== 'string' || !b.warehouseItemId)) throw new ValidationError('Некорректный идентификатор материала.')
    if (b.bomItemId !== undefined && (typeof b.bomItemId !== 'string' || !b.bomItemId)) throw new ValidationError('Некорректная строка спецификации.')
    const authorize = async (tx: any) => {
      const live = await freshProductionActor(tx, session.id)
      const access = requireSectionWrite(live, 'procurement')
      if (access) throw new AccessError(access.status)
      if (productionActionScope(live.roleCodes, 'issue') === 'none') throw new AccessError(403)
      if ((kind === 'SCRAP' || kind === 'WRITE_OFF') && !canRecordFinance(live)) throw new AccessError(403)
    }
    const authorizeLocked = async (tx: any) => {
      const live = await freshProductionActor(tx, session.id)
      if (requireSectionWrite(live, 'procurement')) throw new AccessError(403)
      if (productionActionScope(live.roleCodes, 'issue') === 'none') throw new AccessError(403)
      if ((kind === 'SCRAP' || kind === 'WRITE_OFF') && !canRecordFinance(live)) throw new AccessError(403)
      const production = await tx.production.findFirst({ where: { id: productionId, deletedAt: null }, select: { projectId: true } })
      const project = production ? await tx.project.findFirst({ where: { id: production.projectId, deletedAt: null }, select: { managerId: true } }) : null
      if (!production || !project || !permitsProductionAction(live, 'issue', { managerId: project.managerId })) throw new AccessError(404)
    }
    const quantityMicros = BigInt(microsNumber)
    const result = kind === 'RETURN_TO_WAREHOUSE'
      ? await returnWorkshopWipToWarehouse({ productionId, sourceIssueMovementId: b.sourceIssueMovementId as string | undefined, warehouseItemId: b.warehouseItemId as string | undefined, bomItemId: b.bomItemId as string | undefined, quantityMicros, actorId: session.id, idempotencyKey, reason: b.reason as string | undefined, authorize, authorizeLocked })
      : await consumeWorkshopWip({
        kind, productionId, sourceIssueMovementId: b.sourceIssueMovementId as string | undefined, warehouseItemId: b.warehouseItemId as string | undefined, bomItemId: b.bomItemId as string | undefined, quantityMicros, actorId: session.id, idempotencyKey,
        reason: b.reason as string | undefined, approvedBy: kind === 'SCRAP' || kind === 'WRITE_OFF' ? session.id : undefined,
        allocationId: b.allocationId as string | null | undefined, authorize, authorizeLocked,
      })
    const data = JSON.parse(JSON.stringify(result, (_key, value) => typeof value === 'bigint' ? value.toString() : value))
    return NextResponse.json({ data }, { status: 200, headers: { 'Cache-Control': 'no-store' } })
  } catch (error) {
    if (error instanceof AccessError) return productionError(error, 'wip outflow')
    return mapErrorToResponse(error, 'wip outflow')
  }
}
