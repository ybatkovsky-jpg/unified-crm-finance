import {describe,it,expect} from 'vitest';
import {parseBonus,parseBonusPayment} from '@/lib/db/designer-bonus-validation';
describe('bonus input validation',()=>{
  it.each([null,[],{status:'paid'},{paidAt:'2026-12-16'},{percent:-0.1},{percent:1.1},{percent:'0.1'},{amount:-1},{amount:0.001},{designerId:42},{notes:42}])('rejects invalid bonus %j',v=>expect(()=>parseBonus(v)).toThrow());
  it('accepts zero percent',()=>expect(parseBonus({percent:0})).toEqual({percent:0}));
  it('keeps unspecified values absent',()=>expect(parseBonus({notes:'comment'})).toEqual({notes:'comment'}));
  it.each([{overrideUnmet:true},{overrideUnmet:true,reason:' '},{overrideUnmet:'true'},{userId:'forged'},null])('rejects invalid payout %j',v=>expect(()=>parseBonusPayment(v)).toThrow());
  it('requires and trims exception reason',()=>expect(parseBonusPayment({overrideUnmet:true,reason:' reason '})).toEqual({overrideUnmet:true,reason:'reason'}));
  it('normal payout needs no override',()=>expect(parseBonusPayment({})).toEqual({overrideUnmet:false,reason:undefined}));
});
