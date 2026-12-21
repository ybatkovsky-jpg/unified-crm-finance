import type { Prisma } from '@prisma/client';
import { ConflictError, NotFoundError, ValidationError } from './errors';

/**
 * Procurement demand is tracked per BOMItem in natural units, not by money.
 * A draft already reserves its ordered quantity; cancelled/closed requests
 * release only their ordered remainder. Received quantity is always consumed,
 * even if the request was later cancelled.
 */
export const ACTIVE_PURCHASE_REQUEST_STATUSES = ['draft', 'sent', 'responded', 'partial'] as const;
const ACTIVE_STATUSES = new Set<string>(ACTIVE_PURCHASE_REQUEST_STATUSES);
const RELEASED_STATUSES = new Set(['closed', 'cancelled']);
const QUANTITY_SCALE = 1_000_000;

export type DemandInputLine = { bomItemId: string; quantity: number };

export type PurchaseDemandItem = {
  id: string;
  name: string;
  demand: number;
  received: number;
  reserved: number;
  remaining: number;
  requestIds: string[];
};

export type PurchaseDemandSnapshot = {
  bomId: string;
  status: string;
  items: PurchaseDemandItem[];
};

/**
 * OPS-FIX-01D hardening: quantities are stored as integer micro-units. New
 * inputs with more than 6 decimal places are rejected instead of rounded;
 * historical stored quantities with sub-micro precision fail closed for
 * reconciliation, so rounding can never manufacture available demand.
 */
function toMicros(value: number, source: 'requested' | 'stored' = 'stored'): number {
  const invalid = source === 'requested'
    ? new ValidationError('Количество позиции закупки допускает не более шести знаков после запятой.')
    : new ConflictError('Количество в исторических данных имеет точность выше 1e-6; требуется сверка.');
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw invalid;
  const scaled = value * QUANTITY_SCALE;
  const micros = Math.round(scaled);
  // OPS-FIX-02G.1: strict exact round-trip, no magnitude-dependent tolerance.
  if (micros <= 0 || !Number.isSafeInteger(micros) || micros / QUANTITY_SCALE !== value) throw invalid;
  return micros;
}

function fromMicros(micros: number): number {
  if (!Number.isSafeInteger(micros)) throw new ConflictError('Суммарное количество по позиции закупки превышает безопасный диапазон; требуется сверка.');
  const value = micros / QUANTITY_SCALE;
  if (!Number.isFinite(value) || Math.round(value * QUANTITY_SCALE) !== micros) throw new ConflictError('Количество по позиции закупки вне безопасного диапазона точности.');
  return value;
}

function storedSignedMicros(value: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new ConflictError('Некорректное сохранённое количество по позиции закупки.');
  const micros = Math.round(value * QUANTITY_SCALE);
  if (!Number.isSafeInteger(micros) || micros / QUANTITY_SCALE !== value) throw new ConflictError('Количество в исторических данных имеет точность выше 1e-6; требуется сверка.');
  return micros;
}

function checkedAddMicros(current: number, next: number): number {
  const sum = current + next;
  if (!Number.isSafeInteger(sum)) {
    throw new ConflictError('Суммарное количество по позиции закупки превышает безопасный диапазон; требуется сверка.');
  }
  return sum;
}

/**
 * The single procurement-demand row lock. It must be acquired after the shared
 * financial-period lock and before any PurchaseRequest/PurchaseRequestItem row
 * locks on paths that can change allocated demand.
 */
export async function lockProjectBomForUpdate(
  tx: Pick<Prisma.TransactionClient, '$queryRaw' | 'bOM'>,
  projectId: string,
): Promise<{ id: string; status: string } | null> {
  const ref = await tx.bOM.findUnique({ where: { projectId }, select: { id: true } });
  if (!ref) return null;
  const rows = await tx.$queryRaw<Array<{ id: string; status: string }>>`
    SELECT id, status FROM "BOM" WHERE id = ${ref.id} FOR UPDATE
  `;
  return rows[0] ?? null;
}

/**
 * Read the demand snapshot. The caller must already hold lockProjectBomForUpdate
 * when it is used for a write decision. `excludeItemId` is used only for a
 * quantity edit in a draft: the old draft quantity of that line is ignored so
 * the replacement can be compared with the available remainder.
 */
export async function getPurchaseDemandSnapshot(
  tx: Pick<Prisma.TransactionClient, 'bOM' | 'purchaseRequestItem'>,
  projectId: string,
  options: { excludeItemId?: string } = {},
): Promise<PurchaseDemandSnapshot | null> {
  const bom = await tx.bOM.findUnique({
    where: { projectId },
    select: {
      id: true,
      status: true,
      BOMItem: { select: { id: true, name: true, quantity: true } },
    },
  });
  if (!bom) return null;

  const rows = await tx.purchaseRequestItem.findMany({
    where: { BOMItem: { bomId: bom.id } },
    select: {
      id: true,
      bomItemId: true,
      quantity: true,
      itemStatus: true,
      PurchaseRequest: { select: { id: true, status: true } },
    },
  });

  const receivedMicros = new Map<string, number>();
  const reservedMicros = new Map<string, number>();
  const requestIds = new Map<string, Set<string>>();
  const contributing = (row: { bomItemId: string; PurchaseRequest: { id: string } }) => {
    const set = requestIds.get(row.bomItemId) ?? new Set<string>();
    set.add(row.PurchaseRequest.id);
    requestIds.set(row.bomItemId, set);
  };
  for (const row of rows) {
    if (options.excludeItemId && row.id === options.excludeItemId) continue;
    const quantityMicros = toMicros(row.quantity);
    if (row.itemStatus === 'received') {
      receivedMicros.set(row.bomItemId, checkedAddMicros(receivedMicros.get(row.bomItemId) ?? 0, quantityMicros));
      contributing(row);
      continue;
    }
    if (row.itemStatus !== 'ordered') {
      throw new ConflictError('Обнаружен неизвестный статус позиции закупки; требуется сверка.');
    }
    if (ACTIVE_STATUSES.has(row.PurchaseRequest.status)) {
      reservedMicros.set(row.bomItemId, checkedAddMicros(reservedMicros.get(row.bomItemId) ?? 0, quantityMicros));
      contributing(row);
    } else if (!RELEASED_STATUSES.has(row.PurchaseRequest.status)) {
      throw new ConflictError('Обнаружен неизвестный статус закупочной заявки; требуется сверка.');
    }
  }

  return {
    bomId: bom.id,
    status: bom.status,
    items: bom.BOMItem.map(item => {
      const demandMicros = toMicros(item.quantity);
      const receivedQtyMicros = receivedMicros.get(item.id) ?? 0;
      const reservedQtyMicros = reservedMicros.get(item.id) ?? 0;
      const consumedMicros = checkedAddMicros(receivedQtyMicros, reservedQtyMicros);
      const remainingMicros = demandMicros - consumedMicros;
      if (!Number.isSafeInteger(remainingMicros)) {
        throw new ConflictError('Остаток по позиции закупки превышает безопасный диапазон; требуется сверка.');
      }
      return {
        id: item.id,
        name: item.name,
        demand: fromMicros(demandMicros),
        received: fromMicros(receivedQtyMicros),
        reserved: fromMicros(reservedQtyMicros),
        remaining: fromMicros(remainingMicros),
        requestIds: [...(requestIds.get(item.id) ?? new Set<string>())].sort(),
      };
    }),
  };
}

/**
 * Validate one or more requested lines against the current demand. Callers must
 * hold the BOM FOR UPDATE lock before calling this function, and must re-read
 * the snapshot after waiting for the lock.
 */
export async function assertPurchaseDemandAvailable(
  tx: Pick<Prisma.TransactionClient, 'bOM' | 'purchaseRequestItem'>,
  projectId: string,
  requested: DemandInputLine[],
  options: { excludeItemId?: string; allowNotAbovePrevious?: number } = {},
): Promise<PurchaseDemandSnapshot | null> {
  if (!requested.length) return null;
  const seen = new Set<string>();
  const requestedMicros = new Map<number, number>();
  for (const line of requested) {
    if (typeof line.bomItemId !== 'string' || !line.bomItemId || typeof line.quantity !== 'number' || !Number.isFinite(line.quantity) || line.quantity <= 0) {
      throw new ValidationError('Некорректная позиция закупки.');
    }
    if (seen.has(line.bomItemId)) throw new ValidationError('Позиция спецификации указана в заявке повторно.');
    seen.add(line.bomItemId);
    requestedMicros.set(requested.indexOf(line), toMicros(line.quantity, 'requested'));
  }

  const snapshot = await getPurchaseDemandSnapshot(tx, projectId, options);
  if (!snapshot) throw new NotFoundError('Позиция спецификации этого проекта не найдена.');
  if (snapshot.status !== 'locked') throw new ConflictError('Спецификация должна быть заблокирована для формирования закупочной потребности.');
  const byId = new Map(snapshot.items.map(item => [item.id, item]));
  for (const line of requested) {
    const item = byId.get(line.bomItemId);
    if (!item) throw new NotFoundError('Позиция спецификации этого проекта не найдена.');
    const requestedQtyMicros = requestedMicros.get(requested.indexOf(line))!;
    const remainingMicros = storedSignedMicros(item.remaining);
    // Historical over-allocation is never increased. A quantity edit that is
    // not above the previous value is a safe reduction, even if the old total
    // still exceeds demand and `remaining` is negative.
    const safeReduction = options.allowNotAbovePrevious !== undefined
      && requestedQtyMicros <= toMicros(options.allowNotAbovePrevious);
    if (requestedQtyMicros > remainingMicros && !safeReduction) {
      throw new ConflictError(`Недостаточно нераспределённой потребности по позиции «${item.name}»: доступно ${item.remaining}, запрошено ${line.quantity}.`);
    }
  }
  return snapshot;
}
