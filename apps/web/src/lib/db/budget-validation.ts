import { ValidationError } from './errors';

export const validBudgetPeriod = (value: unknown): value is string =>
  typeof value === 'string' && /^[1-9]\d{3}(?:-Q[1-4]|-(?:0[1-9]|1[0-2]))?$/.test(value);

export function validBudgetAmount(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 &&
    value <= 9999999999999.99 && Number.isSafeInteger(Math.round(value * 100)) &&
    Math.abs(value - Math.round(value * 100) / 100) < 0.000001;
}
export function budgetId(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 200;
}
export function validateBudgetBody(value: unknown, partial = false) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('Некорректные данные бюджета.');
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some(k => !['projectId','categoryId','period','amount','note'].includes(k))) {
    throw new ValidationError('Недопустимое поле бюджета.');
  }
  if ((!partial || 'amount' in body) && !validBudgetAmount(body.amount)) throw new ValidationError('Сумма бюджета должна быть неотрицательной, не более двух знаков после запятой.');
  if ((!partial || 'period' in body) && !validBudgetPeriod(body.period)) throw new ValidationError('Период: ГГГГ, ГГГГ-Q1…Q4 или ГГГГ-ММ.');
  if ((!partial || 'categoryId' in body) && !budgetId(body.categoryId)) throw new ValidationError('Укажите категорию бюджета.');
  if ('projectId' in body && body.projectId !== null && !budgetId(body.projectId)) throw new ValidationError('Некорректный идентификатор проекта.');
  if ('note' in body && body.note !== null && (typeof body.note !== 'string' || body.note.length > 2000)) throw new ValidationError('Некорректное примечание.');
  if (partial && !Object.keys(body).length) throw new ValidationError('Нет изменений.');
  return body as { projectId?: string | null; categoryId?: string; amount?: number; period?: string; note?: string | null };
}
