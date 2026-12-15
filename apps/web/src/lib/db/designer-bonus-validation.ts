import { ValidationError } from './errors';
import { validBudgetAmount,budgetId } from './budget-validation';
export type BonusInput={designerId?:string|null;percent?:number;amount?:number;notes?:string|null};
export function parseBonus(value:unknown):BonusInput {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ValidationError('Некорректные данные бонуса.');
  const d=value as Record<string,unknown>;
  if(Object.keys(d).some(k=>!['designerId','percent','amount','notes'].includes(k)))throw new ValidationError('Недопустимое поле бонуса.');
  if('designerId' in d&&d.designerId!==null&&!budgetId(d.designerId))throw new ValidationError('Некорректный дизайнер.');
  if('percent' in d&&(typeof d.percent!=='number'||!Number.isFinite(d.percent)||d.percent<0||d.percent>1))throw new ValidationError('Процент бонуса должен быть от 0 до 100%.');
  if('amount' in d&&!validBudgetAmount(d.amount))throw new ValidationError('Некорректная сумма бонуса.');
  if('notes' in d&&d.notes!==null&&(typeof d.notes!=='string'||d.notes.length>2000))throw new ValidationError('Некорректное примечание.');
  return d as BonusInput;
}
export function parseBonusPayment(value:unknown):{overrideUnmet:boolean;reason?:string}{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ValidationError('Некорректные данные выплаты.');
  const d=value as Record<string,unknown>;
  if(Object.keys(d).some(k=>!['overrideUnmet','reason'].includes(k))||('overrideUnmet' in d&&typeof d.overrideUnmet!=='boolean'))throw new ValidationError('Недопустимое поле выплаты.');
  if(d.overrideUnmet===true&&(typeof d.reason!=='string'||!d.reason.trim()||d.reason.length>2000))throw new ValidationError('Укажите причину досрочной выплаты.');
  return {overrideUnmet:d.overrideUnmet===true,reason:typeof d.reason==='string'?d.reason.trim():undefined};
}
