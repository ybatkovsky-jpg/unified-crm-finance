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
