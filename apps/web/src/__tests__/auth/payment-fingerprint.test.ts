import { describe, expect, it, vi } from 'vitest';
import type { Invoice, Prisma } from '@prisma/client';
import { assertPaymentFingerprint, fingerprintPayment, assertInvoicePaymentApproval, invoicePaymentReadiness } from '@/lib/db/payment-fingerprint';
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

describe('payment readiness and posting share approval predicate',()=>{
 const bill={...invoice,status:'approved',paidAt:null} as Invoice;
 const make=(active:unknown[],approved:unknown[],currentSupplier=supplier)=>{
  const raw={approvalRequest:{findMany:vi.fn().mockImplementation(({where})=>Promise.resolve(typeof where.status==='string'?approved:active))},
    transaction:{aggregate:vi.fn().mockResolvedValue({_sum:{amount:null}})},$queryRaw:vi.fn().mockResolvedValue([currentSupplier]),
    invoiceItem:{findMany:vi.fn().mockResolvedValue([line])}};
  return raw as unknown as Prisma.TransactionClient;
 };
 const valid={amount:123.45,paymentFingerprint:original};
 it('keeps reconciliation approval distinct from missing payment approval',async()=>{
  const tx=make([],[]);
  await expect(invoicePaymentReadiness(tx,bill)).resolves.toMatchObject({state:'missing'});
  await expect(assertInvoicePaymentApproval(tx,bill)).rejects.toMatchObject({statusCode:409});
 });
 it('shows pending and denies payment',async()=>{
  const tx=make([{status:'pending'}],[]);
  await expect(invoicePaymentReadiness(tx,bill)).resolves.toMatchObject({state:'pending'});
  await expect(assertInvoicePaymentApproval(tx,bill)).rejects.toMatchObject({statusCode:409});
 });
 it('allows exactly one valid full amount and matching fingerprint',async()=>{
  const tx=make([{status:'approved'}],[valid]);
  await expect(invoicePaymentReadiness(tx,bill)).resolves.toMatchObject({state:'ready'});
  await expect(assertInvoicePaymentApproval(tx,bill)).resolves.toBeUndefined();
 });
 it.each([[{...valid,amount:123.44}],[{...valid,paymentFingerprint:null}],[valid,valid]])('fails closed for stale amount, absent fingerprint or duplicate approval',async(...rows)=>{
  const approved=rows[0] instanceof Array?rows[0]:rows;
  const tx=make([{status:'approved'}],approved);
  await expect(invoicePaymentReadiness(tx,bill)).resolves.toMatchObject({state:'invalid'});
  await expect(assertInvoicePaymentApproval(tx,bill)).rejects.toMatchObject({statusCode:409});
 });
 it('fails closed when supplier revision changed',async()=>{
  const tx=make([{status:'approved'}],[valid],{...supplier,paymentRevision:1});
  await expect(invoicePaymentReadiness(tx,bill)).resolves.toMatchObject({state:'invalid'});
  await expect(assertInvoicePaymentApproval(tx,bill)).rejects.toMatchObject({statusCode:409});
 });
 it('shows paid without opening payment again',async()=>{
  await expect(invoicePaymentReadiness(make([],[]),{...bill,paidAt:new Date()})).resolves.toMatchObject({state:'paid'});
 });
});
