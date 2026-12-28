import type {Prisma} from '@prisma/client'
import { prisma } from './prisma'
import { payoutSourceSelect, projectResult } from '@/lib/finance/project-result'
import { warehouseIssueSelect } from './warehouse'
import { fromKopecks, sumKopecks } from '@/lib/finance/money'
import { receivableBalance, supplierBalance, nonNegativeKopecks } from '@/lib/finance/debt-balance'

export async function getOrderFinances(projectId: string, db: Pick<Prisma.TransactionClient,'project'|'transaction'> = prisma as unknown as Prisma.TransactionClient, managerId?:string) {
  const project = await db.project.findFirst({
    where: { id: projectId, deletedAt: null,...(managerId===undefined?{}:{managerId}) },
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
          Transaction: { where: { type: 'expense', status: 'confirmed', deletedAt: null }, select: { amount: true } },
          Counterparty: { select: { name: true } },
        },
      },
    },
  })
  if (!project) return null

  const operations = await db.transaction.findMany({
    where: {
      OR: [{ projectId }, { projectId: null, type: 'expense', Invoice: { projectId } }],
      deletedAt: null,
      status: 'confirmed',
      type: { in: ['income', 'expense'] },
    },
    orderBy: { date: 'desc' },
    select: { id: true, type: true, amount: true, description: true, date: true, invoiceId: true, source: true, externalId: true, performerPayoutLedger: payoutSourceSelect },
  })

  const receipts = operations.filter(operation => operation.type === 'income')
  const { contract: contractAmount, received, outstanding: receivable, overpayment } = receivableBalance(project.contractAmount, receipts)
  const spent = sumKopecks(operations.filter(operation => operation.type === 'expense'), operation => nonNegativeKopecks(operation.amount))
  const offsetRows = (prisma as any).financeCreditMovement?.groupBy ? await (prisma as any).financeCreditMovement.groupBy({ by: ['targetInvoiceId'], where: { targetInvoiceId: { in: project.Invoice.map(i => i.id) }, targetType: 'INVOICE', kind: 'OFFSET' }, _sum: { amountKopecks: true } }) : []
  const offsetByInvoice = new Map<string, bigint>(offsetRows.map((r: any) => [r.targetInvoiceId, r._sum.amountKopecks ?? 0n]))
  const invoiceBalances = project.Invoice.map(invoice => ({ invoice, balance: supplierBalance({ ...invoice, offsetKopecks: offsetByInvoice.get(invoice.id) ?? 0n }) }))
  const bills = invoiceBalances.filter(({ balance }) => balance.outstanding > 0n).map(({ invoice, balance }) => ({
    id: invoice.id, number: invoice.number, partner: invoice.Counterparty.name,
    dueDate: invoice.dueDate, outstanding: balance.outstanding,
  }))
  return {
    managerId: project.managerId,
    data: {
      currency: project.currency,
      contractAmount: fromKopecks(contractAmount),
      received: fromKopecks(received),
      spent: fromKopecks(spent),
      receivable: fromKopecks(receivable),
      overpayment: fromKopecks(overpayment),
      payable: fromKopecks(sumKopecks(bills, bill => bill.outstanding)),
      cashResult: fromKopecks(received - spent),
      invoicePaymentMismatches: invoiceBalances.filter(({balance}) => balance.paymentMarkerMismatch).map(({invoice,balance}) => ({
        refId: invoice.id, declaredPaid: !!invoice.paidAt || invoice.status === 'paid',
        invoiceAmount: fromKopecks(balance.total), confirmedPaid: fromKopecks(balance.paid), outstanding: fromKopecks(balance.outstanding),
      })),
      result: projectResult({ ...project, Transaction: operations }),
      operations: operations.map(({ performerPayoutLedger: _link, ...operation }) => ({ ...operation, amount: fromKopecks(nonNegativeKopecks(operation.amount)) })),
      bills: bills.map(bill => ({ ...bill, outstanding: fromKopecks(bill.outstanding) })),
    },
  }
}
