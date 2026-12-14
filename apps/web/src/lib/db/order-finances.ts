import { prisma } from './prisma'
import { projectResult } from '@/lib/finance/project-result'
import { warehouseIssueSelect } from './warehouse'

export async function getOrderFinances(projectId: string) {
  const project = await prisma.project.findFirst({
    where: { id: projectId, deletedAt: null },
    select: {
      contractAmount: true,
      currency: true,
      managerId: true,
      WarehouseTransaction: warehouseIssueSelect,
      Delivery: { select: { id: true, cost: true, status: true, actualDate: true } },
      Installation: { select: { id: true, cost: true, status: true, actualEndDate: true } },
      DesignerBonus: { select: { id: true, amount: true, status: true, paidAt: true } },
      Invoice: {
        orderBy: { receivedAt: 'desc' },
        select: {
          id: true, number: true, totalAmount: true, paidAt: true, dueDate: true, status: true,
          InvoiceItem: { select: { bomItemId: true, quantity: true } },
          Counterparty: { select: { name: true } },
        },
      },
    },
  })
  if (!project) return null

  const operations = await prisma.transaction.findMany({
    where: {
      OR: [{ projectId }, { projectId: null, Invoice: { projectId } }],
      deletedAt: null,
      status: 'confirmed',
      type: { in: ['income', 'expense'] },
    },
    orderBy: { date: 'desc' },
    select: { id: true, type: true, amount: true, description: true, date: true, invoiceId: true, source: true, externalId: true },
  })

  const toKopecks = (amount: unknown) => Math.round(Number(amount ?? 0) * 100)
  let received = 0
  let spent = 0
  const paidByInvoice = new Map<string, number>()
  for (const operation of operations) {
    const amount = toKopecks(operation.amount)
    if (operation.type === 'income') {
      received += amount
    } else {
      spent += amount
      if (operation.invoiceId) {
        paidByInvoice.set(operation.invoiceId, (paidByInvoice.get(operation.invoiceId) ?? 0) + amount)
      }
    }
  }

  const bills = project.Invoice.flatMap((invoice) => {
    if (invoice.status === 'cancelled' || (invoice.paidAt && !paidByInvoice.has(invoice.id))) return []
    const outstanding = Math.max(0, toKopecks(invoice.totalAmount) - (paidByInvoice.get(invoice.id) ?? 0))
    if (outstanding === 0) return []
    return [{
      id: invoice.id,
      number: invoice.number,
      partner: invoice.Counterparty.name,
      dueDate: invoice.dueDate,
      outstanding: outstanding / 100,
    }]
  })
  const contractAmount = toKopecks(project.contractAmount)
  return {
    managerId: project.managerId,
    data: {
      currency: project.currency,
      contractAmount: contractAmount / 100,
      received: received / 100,
      spent: spent / 100,
      receivable: Math.max(0, contractAmount - received) / 100,
      payable: bills.reduce((total, bill) => total + toKopecks(bill.outstanding), 0) / 100,
      cashResult: (received - spent) / 100,
      result: projectResult({ ...project, Transaction: operations }),
      operations: operations.map((operation) => ({ ...operation, amount: Number(operation.amount) })),
      bills,
    },
  }
}
