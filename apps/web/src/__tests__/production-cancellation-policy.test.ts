import {describe,it,expect} from 'vitest'
import {canCancelProduction,isCancellableProductionStatus,parseProductionCancellationCommand,assertCancellationReplay} from '@/lib/db/production-cancellation-policy'
const command={reason:'Отказ заказчика',idempotencyKey:'cancel-test-000001'}
describe('production cancellation policy',()=>{
 it.each(['admin','director'])('allows %s',role=>expect(canCancelProduction([role])).toBe(true))
 it.each(['manager_designer','technologist','supply','accountant','storekeeper','installer'])('denies %s',role=>expect(canCancelProduction([role])).toBe(false))
 it.each(['planning','active','paused'])('allows status %s',status=>expect(isCancellableProductionStatus(status)).toBe(true))
 it.each(['completed','cancelled','unknown',null])('denies status %s',status=>expect(isCancellableProductionStatus(status)).toBe(false))
 it('normalizes reason',()=>expect(parseProductionCancellationCommand({...command,reason:'  Отказ заказчика  '})).toEqual(command))
 it.each([null,[],{}, {...command,reason:' '},{...command,reason:'x'.repeat(1001)},{...command,reason:'a\u0000b'},{...command,idempotencyKey:'short'},{...command,actorId:'spoof'}])('rejects invalid input %#',input=>expect(()=>parseProductionCancellationCommand(input)).toThrow())
 it('accepts exact replay',()=>expect(()=>assertCancellationReplay({...command,productionId:'p',actorId:'a'},'p','a',command)).not.toThrow())
 it.each([{productionId:'other'},{actorId:'other'},{reason:'other'},{idempotencyKey:'cancel-test-000002'}])('rejects changed replay %#',change=>expect(()=>assertCancellationReplay({...command,productionId:'p',actorId:'a',...change},'p','a',command)).toThrow())
})
