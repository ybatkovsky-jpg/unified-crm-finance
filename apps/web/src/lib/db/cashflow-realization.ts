import type { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { ConflictError } from './errors';

/** Called after recording confirmed expense, while holding the invoice row lock. */
export async function syncInvoiceCashflow(tx: Prisma.TransactionClient, invoiceId: string, transactionId: string, actorId: string, date: Date) {
  const invoice = await tx.invoice.findUniqueOrThrow({where:{id:invoiceId}});
  const plans = await tx.cashFlowPayment.findMany({where:{invoiceId,status:{in:['planned','scheduled']}},take:2});
  if (!plans.length) return null;
  if (plans.length !== 1) throw new ConflictError('По счёту найдено несколько открытых планов. Требуется исправление.');
  const plan=plans[0];
  const { _sum }=await tx.transaction.aggregate({where:{invoiceId,type:'expense',status:'confirmed',deletedAt:null},_sum:{amount:true}});
  const total=Math.round(Number(invoice.totalAmount)*100), actual=Math.round(Number(_sum.amount??0)*100);
  if (!Number.isSafeInteger(total)||!Number.isSafeInteger(actual)||total<=0||actual<0||actual>total) throw new ConflictError('Некорректный остаток плана оплаты.');
  const remaining=total-actual;
  if(plan.projectId!==invoice.projectId||plan.counterpartyId!==invoice.supplierId||plan.type!=='expense') throw new ConflictError('План не соответствует счёту. Требуется исправление.');
  const updated=await tx.cashFlowPayment.update({where:{id:plan.id},data:{
    amount:(remaining===0?total:remaining)/100,status:remaining===0?'paid':plan.status,
    ...(remaining===0?{date}:{}),updatedAt:new Date(),
  }});
  await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'cashflow_payment',entityId:plan.id,
    action:'realize',changes:{before:{amount:Number(plan.amount).toFixed(2),status:plan.status},after:{amount:Number(updated.amount).toFixed(2),status:updated.status}},
    metadata:{invoiceId,transactionId,remaining:remaining/100}}});
  return updated;
}
