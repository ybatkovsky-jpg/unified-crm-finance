import { fromKopecks, percent, toKopecks } from './money'

interface LedgerEntry {
  type: string
  amount: unknown
  date: Date
  invoiceId: string | null
  source: string
  externalId: string | null
  performerPayoutLedger?: { costEvent: { sourceType: string; sourceId: string } } | null
}

export const payoutSourceSelect = {
  select: { costEvent: { select: { sourceType: true, sourceId: true } } },
} as const

interface ProjectCosts {
  Transaction: LedgerEntry[]
  Invoice: {
    id: string; totalAmount: unknown; paidAt: Date | null; status?: string;
    InvoiceItem?: { bomItemId: string | null; quantity: number }[];
  }[]
  WarehouseTransaction?: {
    id: string; bomItemId: string | null; quantity: number; unitCost: unknown; createdAt: Date;
    WarehouseItem: { id: string; name: string; unit: string };
    BOMItem: { price: unknown } | null;
  }[]
  Delivery: { id: string; cost: unknown; status: string; actualDate: Date | null }[]
  Installation: { id: string; cost: unknown; status: string; actualEndDate: Date | null }[]
  DesignerBonus: { id: string; amount: unknown; status: string; paidAt: Date | null } | null
}

export function projectResultKopecks(data: ProjectCosts, range?: { start: Date; end: Date } | null) {
  const costOf = (amount: unknown) => toKopecks(amount ?? 0)
  const inPeriod = (date: Date | null) => !range || (date != null && date >= range.start && date <= range.end)
  const expenses = data.Transaction.filter((entry) => entry.type === 'expense')
  const linkedInvoiceIds = new Set(expenses.flatMap((entry) => entry.invoiceId ? [entry.invoiceId] : []))
  const recordedSources = new Set(expenses.map((entry) => `${entry.source}:${entry.externalId}`))
  const operations = data.Transaction.filter((entry) => inPeriod(entry.date))
  const income = operations.reduce((sum, entry) => entry.type === 'income' ? sum + costOf(entry.amount) : sum, 0n)
  const ledger = operations.reduce((sum, entry) => entry.type === 'expense' ? sum + costOf(entry.amount) : sum, 0n)

  const invoiceFallback = data.Invoice.reduce((sum, invoice) =>
    invoice.status !== 'cancelled' && invoice.paidAt && inPeriod(invoice.paidAt) && !linkedInvoiceIds.has(invoice.id)
      ? sum + costOf(invoice.totalAmount) : sum, 0n)
  const delivery = data.Delivery.reduce((sum, item) =>
    item.status === 'delivered' && inPeriod(item.actualDate) && !recordedSources.has(`delivery_cost:${item.id}`)
      ? sum + costOf(item.cost) : sum, 0n)
  const installation = data.Installation.reduce((sum, item) =>
    item.status === 'completed' && inPeriod(item.actualEndDate) && !recordedSources.has(`installation_cost:${item.id}`)
      ? sum + costOf(item.cost) : sum, 0n)
  const bonus = data.DesignerBonus
  // Cash payouts are already included in ledger. Match through the actual
  // liability, including payouts made before the selected reporting period.
  let designerBonus = 0n
  if (bonus?.status === 'paid' && inPeriod(bonus.paidAt) && !recordedSources.has(`designer_bonus:${bonus.id}`)) {
    const paid = expenses.reduce((sum, entry) => {
      const event = entry.performerPayoutLedger?.costEvent
      return event?.sourceType === 'DESIGNER_BONUS_EARNED' && event.sourceId === `designer-bonus:${bonus.id}`
        ? sum + costOf(entry.amount) : sum
    }, 0n)
    const remainder = costOf(bonus.amount) - paid
    designerBonus = remainder > 0n ? remainder : 0n
  }
  // Движения по материалу, выставленному этому же заказу, покрывает его счёт.
  const invoicedQuantity = new Map<string, number>()
  for (const invoice of data.Invoice) {
    if (invoice.status === 'cancelled') continue
    for (const item of invoice.InvoiceItem ?? []) {
      if (!item.bomItemId || item.quantity <= 0) continue
      invoicedQuantity.set(item.bomItemId, (invoicedQuantity.get(item.bomItemId) ?? 0) + item.quantity)
    }
  }
  const warehouseIssues = (data.WarehouseTransaction ?? []).flatMap(issue => {
    const remaining = issue.bomItemId ? (invoicedQuantity.get(issue.bomItemId) ?? 0) : 0
    const covered = Math.min(issue.quantity, remaining)
    if (issue.bomItemId && covered > 0) invoicedQuantity.set(issue.bomItemId, remaining - covered)
    const quantity = issue.quantity - covered
    if (quantity <= 0 || !inPeriod(issue.createdAt)) return []
    const unitCost = costOf(issue.unitCost ?? issue.BOMItem?.price ?? 0)
    return [{
      id: issue.id, warehouseItemId: issue.WarehouseItem.id, name: issue.WarehouseItem.name,
      unit: issue.WarehouseItem.unit, quantity, unitCost: unitCost > 0n ? unitCost : null,
      amount: unitCost > 0n ? quantityCost(unitCost, quantity) : 0n, date: issue.createdAt,
    }]
  })
  const warehouseMaterials = warehouseIssues.reduce((sum, issue) => sum + issue.amount, 0n)
  const expense = ledger + invoiceFallback + delivery + installation + designerBonus + warehouseMaterials
  const profit = income - expense

  return {
    income, expense, profit,
    margin: percent(profit, income),
    transactionCount: operations.length,
    warehouseIssues,
    expenseBreakdown: {
      ledger, invoiceFallback, delivery, installation, designerBonus, warehouseMaterials,
    },
  }
}

// Warehouse quantities are Float in the schema. Preserve the existing per-line
// rounding policy, multiplying the decimal representation by integer kopecks.
function quantityCost(unit: bigint, quantity: number): bigint {
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error('Invalid warehouse quantity')
  const [mantissa, exponent = '0'] = String(quantity).toLowerCase().split('e')
  const [whole, fraction = ''] = mantissa.split('.')
  const digits = BigInt(whole + fraction)
  const scale = fraction.length - Number(exponent)
  if (scale <= 0) return unit * digits * 10n ** BigInt(-scale)
  const denominator = 10n ** BigInt(scale)
  const numerator = unit * digits
  return (numerator + denominator / 2n) / denominator
}

export function serializeProjectResult(result: ReturnType<typeof projectResultKopecks>) {
  const b = result.expenseBreakdown
  return {
    ...result,
    income: fromKopecks(result.income), expense: fromKopecks(result.expense), profit: fromKopecks(result.profit),
    warehouseIssues: result.warehouseIssues.map(issue => ({
      ...issue, unitCost: issue.unitCost === null ? null : fromKopecks(issue.unitCost), amount: fromKopecks(issue.amount),
    })),
    expenseBreakdown: {
      ledger: fromKopecks(b.ledger), invoiceFallback: fromKopecks(b.invoiceFallback),
      delivery: fromKopecks(b.delivery), installation: fromKopecks(b.installation),
      designerBonus: fromKopecks(b.designerBonus), warehouseMaterials: fromKopecks(b.warehouseMaterials),
    },
  }
}

// Existing order-finance consumers retain the numeric JSON contract.
export function projectResult(data: ProjectCosts, range?: { start: Date; end: Date } | null) {
  return serializeProjectResult(projectResultKopecks(data, range))
}
