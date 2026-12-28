import type { Prisma } from '@prisma/client'
import { ValidationError } from './errors'

export type ProductionAction =
  | 'create' | 'update' | 'delete' | 'confirm-date'
  | 'stage-add' | 'stage-update' | 'stage-delete'
  | 'mail-send' | 'mail-result' | 'mail-receive' | 'mail-attach' | 'cancel'

// Only bind after authorization. Scope ends with COMMIT or ROLLBACK.
export async function productionContext(tx: Prisma.TransactionClient, actorId:string, action:ProductionAction) {
  if (!actorId?.trim()) throw new ValidationError('Не указан автор операции.')
  await tx.$queryRaw`SELECT set_config('crm.production_actor',${actorId},true) AS actor,
    set_config('crm.production_action',${action},true) AS action`
}
