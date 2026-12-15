import { describe, expect, it } from 'vitest';
import type { Invoice } from '@prisma/client';
import { assertPaymentFingerprint, fingerprintPayment } from '@/lib/db/payment-fingerprint';
const invoice = { id: 'i', projectId: 'p', supplierId: 's', number: '1', totalAmount: 123.45 } as unknown as Invoice;
const supplier = { id: 's', name: 'Supplier', inn: '1', kpp: null, bankName: 'Bank', bankAccount: '123', korAccount: null, bik: '123', paymentRevision: 0, deletedAt: null };
const line = { id: 'a', name: 'Part', quantity: 1, price: 123.45, bomItemId: null, isMatch: false, mismatchReason: null };
const original = fingerprintPayment(invoice, supplier, [line]);
describe('payment approval fingerprint', () => {
  it.each(['name','inn','kpp','bankName','bankAccount','korAccount','bik','paymentRevision'] as const)('detects supplier %s change', field => {
    const changed = { ...supplier, [field]: field === 'paymentRevision' ? 1 : 'changed' };
    expect(fingerprintPayment(invoice, changed, [line])).not.toBe(original);
  });
  it.each(['projectId','supplierId','number','invoiceNumber','sourceFileId','rawFileId','rawText'] as const)('detects invoice %s change', field => {
    expect(fingerprintPayment({ ...invoice, [field]: 'changed' }, supplier, [line])).not.toBe(original);
  });
  it('detects amount and line changes', () => {
    expect(fingerprintPayment({ ...invoice, totalAmount: 1 } as unknown as Invoice, supplier, [line])).not.toBe(original);
    expect(fingerprintPayment(invoice, supplier, [{ ...line, quantity: 2 }])).not.toBe(original);
    expect(fingerprintPayment(invoice, supplier, [])).not.toBe(original);
  });
  it('is deterministic irrespective of line order', () => {
    const second = { ...line, id: 'b' };
    expect(fingerprintPayment(invoice, supplier, [line, second])).toBe(fingerprintPayment(invoice, supplier, [second, line]));
  });
  it('ignores mutable payment bookkeeping', () => {
    expect(fingerprintPayment({ ...invoice, paidAt: new Date(), updatedAt: new Date() }, supplier, [line])).toBe(original);
  });
  it('fails closed for missing legacy and mismatched approval versions', () => {
    expect(() => assertPaymentFingerprint(null, original)).toThrow();
    expect(() => assertPaymentFingerprint('different', original)).toThrow();
    expect(() => assertPaymentFingerprint(original, original)).not.toThrow();
  });
});
