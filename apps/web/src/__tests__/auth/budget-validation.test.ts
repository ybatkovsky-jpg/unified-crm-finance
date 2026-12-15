import { describe, expect, it } from 'vitest';
import { validBudgetAmount, validBudgetPeriod, validateBudgetBody } from '@/lib/db/budget-validation';

describe('budget validation', () => {
  it.each(['2026','2026-Q1','2026-Q4','2026-01','2026-12'])('accepts calendar period %s', value => expect(validBudgetPeriod(value)).toBe(true));
  it.each(['2026-00','2026-13','2026-Q0','2026-Q5','all','3m','2026-1',' 2026','0000'])('rejects invalid period %s', value => expect(validBudgetPeriod(value)).toBe(false));
  it.each([0,1,100.01,9999999999999.99])('accepts amount %s', value => expect(validBudgetAmount(value)).toBe(true));
  it.each([-1,0.001,1.0000001,NaN,Infinity,10000000000000,'100',null])('rejects invalid amount %s', value => expect(validBudgetAmount(value)).toBe(false));
  it('rejects raw database fields', () => expect(() => validateBudgetBody({ id: 'forged' }, true)).toThrow());
  it('rejects empty or malformed patches', () => { for (const body of [null, [], {}, { period: null }, { amount: null }]) expect(() => validateBudgetBody(body, true)).toThrow(); });
  it('allows explicit zero and organizational scope', () => expect(validateBudgetBody({ projectId: null, categoryId: 'c', period: '2026-12', amount: 0 })).toMatchObject({ amount: 0, projectId: null }));
});
