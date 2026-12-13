interface LedgerEntry {
  type: string
  amount: unknown
  date: Date
  invoiceId: string | null
  source: string
  externalId: string | null
}

interface ProjectCosts {
  Transaction: LedgerEntry[]
  Invoice: { id: string; totalAmount: unknown; paidAt: Date | null }[]
  Delivery: { id: string; cost: unknown; status: string; actualDate: Date | null }[]
  Installation: { id: string; cost: unknown; status: string; actualEndDate: Date | null }[]
  DesignerBonus: { id: string; amount: unknown; status: string; paidAt: Date | null } | null
}

export function projectResult(data: ProjectCosts, range?: { start: Date; end: Date } | null) {
  const costOf = (amount: unknown) => Math.round(Number(amount ?? 0) * 100)
  const inPeriod = (date: Date | null) => !range || (date != null && date >= range.start && date <= range.end)
  const expenses = data.Transaction.filter((entry) => entry.type === 'expense')
  const linkedInvoiceIds = new Set(expenses.flatMap((entry) => entry.invoiceId ? [entry.invoiceId] : []))
  const recordedSources = new Set(expenses.map((entry) => `${entry.source}:${entry.externalId}`))
  const operations = data.Transaction.filter((entry) => inPeriod(entry.date))
  const income = operations.reduce((sum, entry) => entry.type === 'income' ? sum + costOf(entry.amount) : sum, 0)
  const ledger = operations.reduce((sum, entry) => entry.type === 'expense' ? sum + costOf(entry.amount) : sum, 0)

  const invoiceFallback = data.Invoice.reduce((sum, invoice) =>
    invoice.paidAt && inPeriod(invoice.paidAt) && !linkedInvoiceIds.has(invoice.id)
      ? sum + costOf(invoice.totalAmount) : sum, 0)
  const delivery = data.Delivery.reduce((sum, item) =>
    item.status === 'delivered' && inPeriod(item.actualDate) && !recordedSources.has(`delivery_cost:${item.id}`)
      ? sum + costOf(item.cost) : sum, 0)
  const installation = data.Installation.reduce((sum, item) =>
    item.status === 'completed' && inPeriod(item.actualEndDate) && !recordedSources.has(`installation_cost:${item.id}`)
      ? sum + costOf(item.cost) : sum, 0)
  const bonus = data.DesignerBonus
  const designerBonus = bonus?.status === 'paid' && inPeriod(bonus.paidAt) && !recordedSources.has(`designer_bonus:${bonus.id}`)
    ? costOf(bonus.amount) : 0
  const expense = ledger + invoiceFallback + delivery + installation + designerBonus
  const profit = income - expense

  return {
    income: income / 100, expense: expense / 100, profit: profit / 100,
    margin: income > 0 ? Math.round(profit / income * 100) : 0,
    transactionCount: operations.length,
    expenseBreakdown: {
      ledger: ledger / 100, invoiceFallback: invoiceFallback / 100,
      delivery: delivery / 100, installation: installation / 100, designerBonus: designerBonus / 100,
    },
  }
}
