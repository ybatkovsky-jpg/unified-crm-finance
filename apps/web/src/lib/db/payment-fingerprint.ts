import { createHash } from 'node:crypto';
import type { Invoice, Prisma } from '@prisma/client';
import { ConflictError } from './errors';

type Supplier = {
  id: string; name: string; inn: string | null; kpp: string | null;
  bankName: string | null; bankAccount: string | null; korAccount: string | null;
  bik: string | null; paymentRevision: number; deletedAt: Date | null;
};
type Line = {
  id: string; name: string; quantity: number; price: unknown;
  bomItemId: string | null; isMatch: boolean; mismatchReason: string | null;
};

export function fingerprintPayment(invoice: Invoice, supplier: Supplier, lines: Line[]): string {
  const payload = [
    'payment-fingerprint-v1',
    invoice.id, invoice.projectId, invoice.supplierId, invoice.number,
    invoice.invoiceNumber ?? null, invoice.purchaseRequestId ?? null,
    Number(invoice.totalAmount).toFixed(2), invoice.dueDate?.toISOString() ?? null,
    invoice.sourceFileId ?? null, invoice.rawFileId ?? null, invoice.rawText ?? null,
    supplier.id, supplier.name, supplier.inn, supplier.kpp, supplier.bankName,
    supplier.bankAccount, supplier.korAccount, supplier.bik, supplier.paymentRevision,
    [...lines].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0).map(line => [
      line.id, line.name, line.quantity, Number(line.price).toFixed(2),
      line.bomItemId, line.isMatch, line.mismatchReason,
    ]),
  ];
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

/** Caller must hold the Invoice row lock. FOR SHARE prevents concurrent
 * supplier edits until the approval/decision/payment transaction commits. */
export async function currentPaymentFingerprint(tx: Prisma.TransactionClient, invoice: Invoice): Promise<string> {
  const rows = await tx.$queryRaw<Supplier[]>`
    SELECT "id", "name", "inn", "kpp", "bankName", "bankAccount", "korAccount", "bik", "paymentRevision", "deletedAt"
    FROM "Counterparty" WHERE "id" = ${invoice.supplierId} FOR SHARE
  `;
  const supplier = rows[0];
  if (!supplier || supplier.deletedAt) throw new ConflictError('Поставщик недоступен. Проверьте реквизиты.');
  const lines = await tx.invoiceItem.findMany({ where: { invoiceId: invoice.id } });
  return fingerprintPayment(invoice, supplier, lines);
}

export function assertPaymentFingerprint(stored: string | null, current: string) {
  if (!stored || stored !== current) {
    throw new ConflictError('Реквизиты или содержание счёта изменились либо отсутствует подтверждённая версия. Требуется повторное согласование.');
  }
}

/** Caller holds the Invoice row lock. Same approval predicate for posting
 * payment and reporting readiness to the invoice detail UI. */
export async function assertInvoicePaymentApproval(tx: Prisma.TransactionClient, invoice: Invoice) {
  const approved = await tx.approvalRequest.findMany({
    where: { type: 'payment', entityId: invoice.id, status: 'approved', decidedBy: { not: null }, decidedAt: { not: null } },
    select: { amount: true, paymentFingerprint: true },
    take: 2,
  });
  if (approved.length !== 1 || approved[0].amount == null ||
      Math.round(Number(approved[0].amount) * 100) !== Math.round(Number(invoice.totalAmount) * 100)) {
    throw new ConflictError('Требуется действующее согласование полной суммы счёта.');
  }
  assertPaymentFingerprint(approved[0].paymentFingerprint, await currentPaymentFingerprint(tx, invoice));
}

export type InvoicePaymentReadiness = {
  state: 'not_approved' | 'missing' | 'pending' | 'invalid' | 'ready' | 'paid';
  message: string;
};

/** Read-only, under the same invoice lock. No approval identity, actor or
 * fingerprint is returned to users who only have invoice read access. */
export async function invoicePaymentReadiness(tx: Prisma.TransactionClient, invoice: Invoice): Promise<InvoicePaymentReadiness> {
  if (invoice.paidAt) return {state:'paid',message:'Оплата счёта проведена.'};
  if (invoice.status !== 'approved') return {state:'not_approved',message:'Сначала одобрите сверенный счёт.'};
  const active = await tx.approvalRequest.findMany({
    where:{type:'payment',entityId:invoice.id,status:{in:['pending','approved']}},
    select:{status:true},take:2,
  });
  const {_sum}=await tx.transaction.aggregate({where:{invoiceId:invoice.id,type:'expense',status:'confirmed',deletedAt:null},_sum:{amount:true}});
  const total=Math.round(Number(invoice.totalAmount)*100),paid=Math.round(Number(_sum.amount??0)*100);
  if(!Number.isSafeInteger(total)||!Number.isSafeInteger(paid)||total<=0||paid<0||paid>=total)
    return {state:'invalid',message:'Проверьте сумму счёта и проведённые оплаты.'};
  if(!active.length&&paid===0)return {state:'missing',message:'Счёт одобрен, но оплата ещё не согласована. Создайте заявку на оплату.'};
  if(active.length===1&&active[0].status==='pending')return {state:'pending',message:'Заявка на оплату ожидает решения руководителя.'};
  try{
    await assertInvoicePaymentApproval(tx,invoice);
    return {state:'ready',message:'Оплата полной суммы согласована.'};
  }catch(error){
    if(!(error instanceof ConflictError))throw error;
    return {state:'invalid',message:error.message};
  }
}
