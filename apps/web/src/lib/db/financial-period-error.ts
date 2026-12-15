import { ConflictError } from './errors';

/** Preserve the same closed-period error contract for model writes and raw SQL. */
export function rethrowFinancialPeriodError(error: unknown): never {
  const message=error instanceof Error?error.message:String(error);
  if(message.includes('CRM_PERIOD_CLOSED:')) {
    const period=message.match(/CRM_PERIOD_CLOSED:\s*([1-9]\d{3}(?:-Q[1-4]|-(?:0[1-9]|1[0-2]))?)(?![\d-])/)?.[1];
    throw new ConflictError(period?`Финансовый период ${period} закрыт. Переоткройте его с причиной или оформите корректировку в открытом периоде.`:'Закрытый финансовый учёт: операция запрещена.');
  }
  throw error;
}
