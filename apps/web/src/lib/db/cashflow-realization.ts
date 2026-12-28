import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError } from './errors';
import { bankKopecks,bankStoredAmount } from '@/lib/finance/bank-money';
import { sumKopecks } from '@/lib/finance/money';

/** Called after recording confirmed expense, while holding the invoice row lock. */
export async function syncInvoiceCashflow(tx: Prisma.TransactionClient, invoiceId: string, transactionId: string, actorId: string, date: Date, source: 'payment' | 'offset' = 'payment') {
  const invoice = await tx.invoice.findUniqueOrThrow({where:{id:invoiceId}});
  const plans = await tx.cashFlowPayment.findMany({where:{invoiceId,status:{in:['planned','scheduled']}},take:2});
  if (!plans.length) return null;
  if (plans.length !== 1) throw new ConflictError('По счёту найдено несколько открытых планов. Требуется исправление.');
  const plan=plans[0];
  const payments=await tx.transaction.findMany({where:{invoiceId,type:'expense',status:'confirmed',deletedAt:null},select:{amount:true}});
  const offsets=await tx.financeCreditMovement.aggregate({where:{targetInvoiceId:invoiceId,targetType:'INVOICE',kind:'OFFSET'},_sum:{amountKopecks:true}});
  const total=bankKopecks(invoice.totalAmount), actual=sumKopecks(payments,p=>bankKopecks(p.amount))+ (offsets._sum.amountKopecks??0n);
  if (total<=0n||actual<0n||actual>total) throw new ConflictError('Некорректный остаток плана оплаты.');
  const remaining=total-actual;
  if(plan.projectId!==invoice.projectId||plan.counterpartyId!==invoice.supplierId||plan.type!=='expense') throw new ConflictError('План не соответствует счёту. Требуется исправление.');
  const updated=await tx.cashFlowPayment.update({where:{id:plan.id},data:{
    amount:bankStoredAmount(remaining===0n?total:remaining),status:remaining===0n?'paid':plan.status,
    ...(remaining===0n?{date}:{}),updatedAt:new Date(),
  }});
  await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'cashflow_payment',entityId:plan.id,
    action:source==='offset'?'offset_reduction':'realize',changes:{before:{amount:Number(plan.amount).toFixed(2),status:plan.status},after:{amount:Number(updated.amount).toFixed(2),status:updated.status}},
    metadata:{invoiceId,transactionId,source,remaining:bankStoredAmount(remaining)}}});
  return updated;
}
