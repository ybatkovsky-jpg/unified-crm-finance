import { ValidationError, ConflictError } from './errors';
import { budgetId, validBudgetAmount } from './budget-validation';

export const paymentTypes = ['income','expense'] as const;
export const paymentStatuses = ['planned','scheduled','paid','cancelled'] as const;
export type PaymentStatus = typeof paymentStatuses[number];
export type PaymentType = typeof paymentTypes[number];
export function validPaymentDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) return false;
  const day = new Date(value.slice(0,10)+'T00:00:00.000Z');
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0,10) === value.slice(0,10) && Number.isFinite(Date.parse(value));
}
export type PaymentPlanInput = {
  date: Date; amount: number; type: PaymentType; projectId?: string | null;
  counterpartyId?: string | null; invoiceId?: string | null; description?: string | null;
  status?: PaymentStatus; dueDate?: Date | null;
};
export function parsePaymentPlan(value: unknown, partial = false): Partial<PaymentPlanInput> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('Некорректные данные платежа.');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(k => !['date','amount','type','projectId','counterpartyId','invoiceId','description','status','dueDate'].includes(k))) throw new ValidationError('Недопустимое поле платежа.');
  if ((!partial || 'date' in body) && !validPaymentDate(body.date)) throw new ValidationError('Укажите корректную дату платежа.');
  if ((!partial || 'amount' in body) && (!validBudgetAmount(body.amount) || body.amount <= 0)) throw new ValidationError('Сумма платежа должна быть положительной с точностью до копейки.');
  if ((!partial || 'type' in body) && !paymentTypes.includes(body.type as PaymentType)) throw new ValidationError('Некорректный тип платежа.');
  for (const field of ['projectId','counterpartyId','invoiceId']) if (field in body && body[field] !== null && !budgetId(body[field])) throw new ValidationError('Некорректная ссылка платежа.');
  if ('description' in body && body.description !== null && (typeof body.description !== 'string' || body.description.length > 2000)) throw new ValidationError('Некорректное описание платежа.');
  if ('dueDate' in body && body.dueDate !== null && !validPaymentDate(body.dueDate)) throw new ValidationError('Некорректный срок платежа.');
  if ('status' in body) {
    if (body.status === 'paid') throw new ConflictError('Оплата фиксируется только через финансовую операцию.');
    if (!paymentStatuses.includes(body.status as PaymentStatus) || (!partial && body.status === 'cancelled')) throw new ValidationError('Некорректный статус планового платежа.');
  }
  if (partial && !Object.keys(body).length) throw new ValidationError('Нет изменений.');
  const result = {...body};
  if ('date' in body) result.date = new Date(body.date as string);
  if ('dueDate' in body && body.dueDate !== null) result.dueDate = new Date(body.dueDate as string);
  return result as Partial<PaymentPlanInput>;
}
export function assertPlanTransition(current: string, next?: string) {
  if (!['planned','scheduled'].includes(current)) throw new ConflictError('Закрытый или отменённый платёж изменять нельзя.');
  if (next !== undefined && !['planned','scheduled','cancelled'].includes(next)) throw new ConflictError('Недопустимый переход статуса планового платежа.');
}
