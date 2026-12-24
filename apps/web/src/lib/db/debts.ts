/**
 * DebtsRepository — дебиторская и кредиторская задолженность (FIN-05).
 *
 * Дебиторка (нам должны клиенты): contractAmount − полученные income-платежи.
 * Кредиторка (мы должны): неоплаченные счета поставщикам + невыплаченные бонусы дизайнерам.
 * Просрочка определяется по dueDate (счета) / endDate (проекты).
 */

import { prisma } from './prisma';
import { fromKopecks, sumKopecks } from '@/lib/finance/money';
import { receivableBalance, supplierBalance, nonNegativeKopecks } from '@/lib/finance/debt-balance';

export interface ReceivableItem {
  projectId: string;
  projectName: string;
  externalNumber: string;
  clientName: string;
  contractAmount: number;
  received: number;
  amount: number; // долг
  dueDate: string | null;
  overdue: boolean;
}

export interface PayableItem {
  type: 'supplier' | 'designer';
  counterpartyName: string;
  projectName: string | null;
  amount: number;
  dueDate: string | null;
  overdue: boolean;
  refId: string; // invoice.id или designerBonus.id
}

export interface DebtSummary {
  receivables: ReceivableItem[];
  overpayments: Array<{ projectId: string; projectName: string; externalNumber: string; amount: number }>;
  invoicePaymentMismatches: Array<{ refId: string; projectName: string | null; declaredPaid: boolean; invoiceAmount: number; confirmedPaid: number; outstanding: number }>;
  payables: PayableItem[];
  totals: {
    receivableTotal: number;
    overpaymentTotal: number;
    receivableOverdue: number;
    payableTotal: number;
    payableOverdue: number;
  };
}

export class DebtsRepository {
  async getSummary(managerId?: string, includeDesigner = true): Promise<DebtSummary> {
    const now = new Date();
    const projectScope = {deletedAt:null,...(managerId?{managerId}:{})};

    // ── Дебиторка: проекты, где contractAmount > полученных income-платежей ──
    const projects = await prisma.project.findMany({
      where: projectScope,
      select: {
        id: true,
        name: true,
        externalNumber: true,
        contractAmount: true,
        endDate: true,
        Contact: { select: { type: true, companyName: true, firstName: true, lastName: true } },
        Transaction: {
          where: { type: 'income', deletedAt: null, status:'confirmed' },
          select: { amount: true },
        },
      },
    });

    const clientBalances = projects
      .map((p) => {
        const { contract: contractAmount, received, outstanding: amount, overpayment } = receivableBalance(p.contractAmount, p.Transaction);
        const clientName = p.Contact
          ? p.Contact.type === 'company'
            ? p.Contact.companyName || 'Юрлицо'
            : [p.Contact.lastName, p.Contact.firstName].filter(Boolean).join(' ') || 'Физлицо'
          : 'Без контрагента';
        const dueDate = p.endDate;
        return {
          projectId: p.id,
          projectName: p.name,
          externalNumber: p.externalNumber,
          clientName,
          contractAmount,
          received,
          amount,
          overpayment,
          dueDate: dueDate ? dueDate.toISOString() : null,
          overdue: dueDate ? dueDate < now && amount > 0n : false,
        };
      });
    const receivables = clientBalances.filter(r => r.amount > 0n);
    const overpayments = clientBalances.filter(r => r.overpayment > 0n);

    // ── Кредиторка поставщикам: неоплаченные счета ──
    const unpaidInvoices = await prisma.invoice.findMany({
      where: { status:{not:'cancelled'}, Project:projectScope },
      select: {
        id: true,
        totalAmount: true,
        status: true,
        paidAt: true,
        dueDate: true,
        invoiceNumber: true,
        Transaction:{where:{type:'expense',status:'confirmed',deletedAt:null},select:{amount:true}},
        Counterparty: { select: { name: true } },
        Project: { select: { name: true, externalNumber: true } },
      },
    });

    const offsetRows = await prisma.financeCreditMovement.groupBy({ by: ['targetInvoiceId'], where: { targetInvoiceId: { in: unpaidInvoices.map(i => i.id) }, targetType: 'INVOICE', kind: 'OFFSET' }, _sum: { amountKopecks: true } });
    const offsetByInvoice = new Map(offsetRows.map(r => [r.targetInvoiceId, r._sum.amountKopecks ?? 0n]));
    const invoiceBalances = unpaidInvoices.map(inv => {
      const balance = supplierBalance({ ...inv, offsetKopecks: offsetByInvoice.get(inv.id) ?? 0n });
      return {
        type: 'supplier' as const,
        counterpartyName: inv.Counterparty?.name ?? 'Поставщик',
        projectName: inv.Project ? `${inv.Project.externalNumber} — ${inv.Project.name}` : null,
        amount: balance.outstanding,
        dueDate: inv.dueDate ? inv.dueDate.toISOString() : null,
        overdue: inv.dueDate ? inv.dueDate < now : false,
        refId: inv.id,
        balance,
        declaredPaid: !!inv.paidAt || inv.status === 'paid',
      };
    });
    const supplierPayables = invoiceBalances.filter(p => p.amount > 0n);

    // ── Кредиторка исполнителям: только заработанные OPEN/PARTIAL обязательства ──
    // Pending/unearned DesignerBonus configuration is not a liability. Ledger outstanding is authoritative.
    const earnedLiabilities = includeDesigner ? await prisma.performerLiability.findMany({
      where: {
        status: { in: ['OPEN', 'PARTIAL'] },
        outstandingKopecks: { gt: 0n },
        costEvent: { project: projectScope },
      },
      select: {
        id: true,
        performerId: true,
        outstandingKopecks: true,
        costEvent: { select: { project: { select: { name: true, externalNumber: true } } } },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    }) : [];
    const performerIds = [...new Set(earnedLiabilities.map(l => l.performerId).filter((id): id is string => !!id))];
    const performers = performerIds.length ? await prisma.user.findMany({ where: { id: { in: performerIds } }, select: { id: true, name: true, email: true } }) : [];
    const performerById = new Map(performers.map(u => [u.id, u]));
    const designerPayables = earnedLiabilities.map((l) => ({
      type: 'designer' as const,
      counterpartyName: (l.performerId ? performerById.get(l.performerId)?.name ?? performerById.get(l.performerId)?.email : null) ?? 'Исполнитель',
      projectName: l.costEvent.project ? `${l.costEvent.project.externalNumber} — ${l.costEvent.project.name}` : null,
      amount: l.outstandingKopecks,
      dueDate: null,
      overdue: false,
      refId: l.id,
    }));

    const payables = [...supplierPayables, ...designerPayables];

    const receivableTotal = sumKopecks(receivables, r => r.amount);
    const receivableOverdue = sumKopecks(receivables.filter(r => r.overdue), r => r.amount);
    const payableTotal = sumKopecks(payables, p => p.amount);
    const payableOverdue = sumKopecks(payables.filter(p => p.overdue), p => p.amount);

    return {
      receivables: receivables.map(({ overpayment, contractAmount, received, amount, ...r }) => ({
        ...r, contractAmount: fromKopecks(contractAmount), received: fromKopecks(received), amount: fromKopecks(amount),
      })),
      overpayments: overpayments.map(r => ({ projectId: r.projectId, projectName: r.projectName, externalNumber: r.externalNumber, amount: fromKopecks(r.overpayment) })),
      invoicePaymentMismatches: invoiceBalances.filter(p => p.balance.paymentMarkerMismatch).map(p => ({
        refId: p.refId, projectName: p.projectName, declaredPaid: p.declaredPaid,
        invoiceAmount: fromKopecks(p.balance.total), confirmedPaid: fromKopecks(p.balance.paid), outstanding: fromKopecks(p.balance.outstanding),
      })),
      payables: payables.map(p => ({
        type: p.type, counterpartyName: p.counterpartyName, projectName: p.projectName, amount: fromKopecks(p.amount),
        dueDate: p.dueDate, overdue: p.overdue, refId: p.refId,
      })),
      totals: {
        receivableTotal: fromKopecks(receivableTotal),
        receivableOverdue: fromKopecks(receivableOverdue),
        overpaymentTotal: fromKopecks(sumKopecks(overpayments, r => r.overpayment)),
        payableTotal: fromKopecks(payableTotal),
        payableOverdue: fromKopecks(payableOverdue),
      },
    };
  }
}

export const debts = new DebtsRepository();
export default debts;
