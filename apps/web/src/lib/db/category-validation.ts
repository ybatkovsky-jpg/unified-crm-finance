import { ValidationError } from './errors';
import { budgetId } from './budget-validation';
export type CategoryInput = { name:string; type:'income'|'expense'; parentId?:string|null; order?:number; isActive?:boolean };
export function parseCategory(value:unknown,partial=false):Partial<CategoryInput> {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new ValidationError('Некорректная статья.');
  const d=value as Record<string,unknown>;
  if(Object.keys(d).some(k=>!['name','type','parentId','order','isActive'].includes(k)) || (partial&&!Object.keys(d).length))throw new ValidationError('Недопустимые поля статьи.');
  if((!partial||'name' in d)&&(typeof d.name!=='string'||!d.name.trim()||d.name.length>200))throw new ValidationError('Некорректное название статьи.');
  if((!partial||'type' in d)&&!['income','expense'].includes(d.type as string))throw new ValidationError('Некорректный тип статьи.');
  if('parentId' in d&&d.parentId!==null&&!budgetId(d.parentId))throw new ValidationError('Некорректная родительская статья.');
  if('order' in d&&(typeof d.order!=='number'||!Number.isInteger(d.order)||d.order<0||d.order>2147483647))throw new ValidationError('Некорректный порядок.');
  if('isActive' in d&&typeof d.isActive!=='boolean')throw new ValidationError('Некорректный статус.');
  return {...d,...(typeof d.name==='string'?{name:d.name.trim()}: {})} as Partial<CategoryInput>;
}
