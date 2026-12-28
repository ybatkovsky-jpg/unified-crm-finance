export const CANCELLABLE_PRODUCTION_STATUSES = ['planning','active','paused'] as const
export type CancellableProductionStatus = typeof CANCELLABLE_PRODUCTION_STATUSES[number]
export const MAX_CANCELLATION_REASON_LENGTH = 1000
export interface ProductionCancellationCommand { reason: string; idempotencyKey: string }
export interface ExistingProductionCancellation extends ProductionCancellationCommand { productionId: string; actorId: string }
export class ProductionCancellationError extends Error {
  constructor(readonly statusCode: 400|403|404|409, message: string) {
    super(message)
    this.name = 'ProductionCancellationError'
  }
}
export function canCancelProduction(roles: readonly string[]): boolean {
  return roles.some(role => role === 'admin' || role === 'director')
}
export function isCancellableProductionStatus(status: unknown): status is CancellableProductionStatus {
  return CANCELLABLE_PRODUCTION_STATUSES.some(value => value === status)
}
export function assertCancellableProductionStatus(status: unknown): asserts status is CancellableProductionStatus {
  if (!isCancellableProductionStatus(status)) throw new ProductionCancellationError(409,'Текущий статус наряда не допускает отмену.')
}
export function parseProductionCancellationCommand(input: unknown): ProductionCancellationCommand {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ProductionCancellationError(400,'Ожидается объект команды отмены.')
  const body = input as Record<string,unknown>
  if (Object.keys(body).some(key => key !== 'reason' && key !== 'idempotencyKey')) throw new ProductionCancellationError(400,'Команда содержит недопустимые поля.')
  if (typeof body.reason !== 'string') throw new ProductionCancellationError(400,'Укажите причину отмены.')
  const reason = body.reason.trim()
  if (!reason || Array.from(reason).length > MAX_CANCELLATION_REASON_LENGTH) throw new ProductionCancellationError(400,'Причина должна содержать от 1 до 1000 символов.')
  for (const character of reason) {
    const code = character.codePointAt(0)!
    if ((code < 32 && ![9,10,13].includes(code)) || (code >= 127 && code <= 159) || (code >= 0xd800 && code <= 0xdfff)) throw new ProductionCancellationError(400,'Причина содержит недопустимые символы.')
  }
  if (typeof body.idempotencyKey !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(body.idempotencyKey)) throw new ProductionCancellationError(400,'Некорректный ключ отмены.')
  return {reason,idempotencyKey:body.idempotencyKey}
}
export function assertCancellationReplay(existing: ExistingProductionCancellation, productionId: string, actorId: string, command: ProductionCancellationCommand): void {
  if (existing.productionId !== productionId || existing.actorId !== actorId || existing.reason !== command.reason || existing.idempotencyKey !== command.idempotencyKey) throw new ProductionCancellationError(409,'Наряд уже отменён или ключ операции использован.')
}
