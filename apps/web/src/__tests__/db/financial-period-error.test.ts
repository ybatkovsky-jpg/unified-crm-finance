import {describe,it,expect} from 'vitest'
import {rethrowFinancialPeriodError} from '@/lib/db/financial-period-error'

describe('financial period error mapping',()=>{
 it('maps raw SQL and model errors to the existing 409 message',()=>{
  for(const period of ['2096-02','2096-Q1','2096']){
   try{rethrowFinancialPeriodError(new Error('Raw query failed: CRM_PERIOD_CLOSED: '+period))}
   catch(error){expect(error).toMatchObject({statusCode:409,message:'Финансовый период '+period+' закрыт. Переоткройте его с причиной или оформите корректировку в открытом периоде.'});continue}
   throw new Error('Expected conflict')
  }
 })
 it('preserves fallback conflict and unrelated errors',()=>{
  expect(()=>rethrowFinancialPeriodError(new Error('CRM_PERIOD_CLOSED: closing requires READ COMMITTED'))).toThrow('Закрытый финансовый учёт: операция запрещена.')
  const original=new Error('unrelated database error')
  try{rethrowFinancialPeriodError(original)}catch(error){expect(error).toBe(original)}
 })
})
