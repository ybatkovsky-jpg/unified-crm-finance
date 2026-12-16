import {beforeEach,describe,expect,it,vi} from 'vitest'
import type {SessionUser} from '@/lib/auth/session'
const mocks=vi.hoisted(()=>{
 const tx={$queryRaw:vi.fn(),purchaseRequestItem:{findUnique:vi.fn(),update:vi.fn()},warehouseItem:{findMany:vi.fn()}}
 return {tx,transaction:vi.fn((fn:any)=>fn(tx)),create:vi.fn(),apply:vi.fn(),canModify:vi.fn()}
})
vi.mock('@/lib/db/prisma',()=>({prisma:{$transaction:mocks.transaction}}))
vi.mock('@/lib/db/warehouse',()=>({warehouse:{create:mocks.create,applyTransaction:mocks.apply}}))
vi.mock('@/lib/auth/permissions',()=>({canModify:mocks.canModify}))
import {receivePurchaseItem,ReceiptForbiddenError} from '@/lib/db/purchase-receipt'
import {ConflictError} from '@/lib/db/errors'
const actor={id:'manager'} as SessionUser
const fixture=()=>({id:'i',itemStatus:'ordered',quantity:2,bomItemId:'b',BOMItem:{name:'part',article:'a',category:null,unit:'шт',BOM:{projectId:'p'}},PurchaseRequest:{number:'PR-1',projectId:'p',Project:{managerId:'manager'}}})
beforeEach(()=>{vi.clearAllMocks();mocks.tx.purchaseRequestItem.findUnique.mockResolvedValue(fixture());mocks.tx.warehouseItem.findMany.mockResolvedValue([{id:'w',unit:'шт',article:'a'}]);mocks.canModify.mockReturnValue(true);mocks.apply.mockResolvedValue({});mocks.tx.purchaseRequestItem.update.mockResolvedValue({itemStatus:'received'})})
describe('E04-01 atomic receipt',()=>{
 it('locks before reading, passes same tx and trace, updates status only after warehouse success',async()=>{
   await receivePurchaseItem('i',actor)
   expect(mocks.tx.$queryRaw.mock.calls[0][0].join('')).toContain('pg_advisory_xact_lock_shared(19261216,45)')
   expect(mocks.tx.$queryRaw.mock.calls[1][0].join('')).toContain('FROM "PurchaseRequestItem"')
   expect(mocks.tx.$queryRaw.mock.invocationCallOrder[1]).toBeLessThan(mocks.tx.purchaseRequestItem.findUnique.mock.invocationCallOrder[0])
   expect(mocks.apply).toHaveBeenCalledWith('w',expect.objectContaining({type:'in',quantity:2,bomItemId:'b'}),mocks.tx,expect.any(Date),{projectId:'p',unitCost:null,purchaseRequestItemId:'i'})
   expect(mocks.apply.mock.invocationCallOrder[0]).toBeLessThan(mocks.tx.purchaseRequestItem.update.mock.invocationCallOrder[0])
 })
 it('replay rejects before stock writes',async()=>{mocks.tx.purchaseRequestItem.findUnique.mockResolvedValue({...fixture(),itemStatus:'received'});await expect(receivePurchaseItem('i',actor)).rejects.toBeInstanceOf(ConflictError);expect(mocks.apply).not.toHaveBeenCalled()})
 it('preserves ownership check',async()=>{mocks.canModify.mockReturnValue(false);await expect(receivePurchaseItem('i',actor)).rejects.toBeInstanceOf(ReceiptForbiddenError);expect(mocks.apply).not.toHaveBeenCalled()})
 it('rejects ambiguous cards',async()=>{mocks.tx.warehouseItem.findMany.mockResolvedValue([{id:'1'},{id:'2'}]);await expect(receivePurchaseItem('i',actor)).rejects.toBeInstanceOf(ConflictError);expect(mocks.create).not.toHaveBeenCalled();expect(mocks.apply).not.toHaveBeenCalled()})
 it('propagates period/stock failure without marking received',async()=>{mocks.apply.mockRejectedValueOnce(new ConflictError('closed'));await expect(receivePurchaseItem('i',actor)).rejects.toThrow('closed');expect(mocks.tx.purchaseRequestItem.update).not.toHaveBeenCalled()})
 it('rejects cross-project BOM',async()=>{const f=fixture();f.BOMItem.BOM.projectId='other';mocks.tx.purchaseRequestItem.findUnique.mockResolvedValue(f);await expect(receivePurchaseItem('i',actor)).rejects.toBeInstanceOf(ConflictError);expect(mocks.apply).not.toHaveBeenCalled()})
})
