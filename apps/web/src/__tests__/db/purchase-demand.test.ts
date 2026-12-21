import {describe,it,expect,vi} from 'vitest'
import type {Prisma} from '@prisma/client'
import {getPurchaseDemandSnapshot,assertPurchaseDemandAvailable,lockProjectBomForUpdate} from '@/lib/db/purchase-demand'
import {ConflictError,NotFoundError,ValidationError} from '@/lib/db/errors'

type Row={id:string;bomItemId:string;quantity:number;itemStatus:string;PurchaseRequest:{id:string;status:string}}
const row=(id:string,requestStatus:string,itemStatus:string,quantity:number,bomItemId='i1'):Row=>({id,bomItemId,quantity,itemStatus,PurchaseRequest:{id:'pr-'+id,status:requestStatus}})
function makeTx(rows:Row[]=[],items=[{id:'i1',name:'ЛДСП',quantity:100}],bomStatus='locked'){
  return {bOM:{findUnique:vi.fn().mockResolvedValue({id:'bom1',status:bomStatus,BOMItem:items})},purchaseRequestItem:{findMany:vi.fn().mockResolvedValue(rows)},$queryRaw:vi.fn().mockResolvedValue([{id:'bom1',status:bomStatus}])}
}
const tx=(o:ReturnType<typeof makeTx>)=>o as unknown as Prisma.TransactionClient

describe('OPS procurement demand per BOMItem',()=>{
  it('reserves draft/sent/responded/partial and keeps received consumed on cancelled request',async()=>{
    const o=makeTx([row('a','draft','ordered',10),row('b','sent','ordered',10),row('c','responded','ordered',10),row('d','partial','ordered',10),row('e','closed','ordered',7),row('f','cancelled','ordered',9),row('g','cancelled','received',5)])
    const snap=await getPurchaseDemandSnapshot(tx(o),'p1')
    expect(snap?.items[0]).toMatchObject({demand:100,reserved:40,received:5,remaining:55})
  })
  it('detects historical over-allocation in natural units',async()=>{
    const snap=await getPurchaseDemandSnapshot(tx(makeTx([row('a','draft','ordered',4)],[{id:'i1',name:'материал',quantity:1}])),'p1')
    expect(snap?.items[0]).toMatchObject({demand:1,reserved:4,remaining:-3})
  })
  it('blocks allocation above remaining',async()=>{
    const o=makeTx([row('a','draft','ordered',30)])
    await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity:71}])).rejects.toBeInstanceOf(ConflictError)
    await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity:70}])).resolves.toBeTruthy()
  })
  it('rejects duplicate payload lines and non-positive or non-finite quantity',async()=>{
    const o=makeTx()
    await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity:1},{bomItemId:'i1',quantity:2}])).rejects.toBeInstanceOf(ValidationError)
    for(const quantity of [0,-1,Number.NaN,Number.POSITIVE_INFINITY]) await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity}])).rejects.toBeInstanceOf(ValidationError)
  })
  it('rejects sub-micro input instead of rounding it into cumulative over-allocation',async()=>{
    const o=makeTx()
    for(const quantity of [0.0000004,1.0000001,0.0000000001,1e-15,Number.MIN_VALUE]) await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity}])).rejects.toBeInstanceOf(ValidationError)
  })
  it('does not use a positive tolerance at the demand boundary (micro-unit exact comparison)',async()=>{
    // 100 − 99.999999 = exactly 0.000001. Even 0.000002 (old epsilon would allow it) must fail.
    const o=makeTx([row('a','draft','ordered',99.999999)])
    await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity:0.000001}])).resolves.toBeTruthy()
    await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity:0.000002}])).rejects.toBeInstanceOf(ConflictError)
  })
  it('fails closed if stored quantity has sub-micro precision',async()=>{
    const o=makeTx([row('a','draft','ordered',0.0000004)])
    await expect(getPurchaseDemandSnapshot(tx(o),'p1')).rejects.toBeInstanceOf(ConflictError)
  })
  it('fails closed if accumulated micro-units exceed the safe integer range',async()=>{
    const huge=9_000_000_000
    const o=makeTx([row('a','draft','ordered',huge),row('b','draft','ordered',huge)],[{id:'i1',name:'материал',quantity:huge}])
    await expect(getPurchaseDemandSnapshot(tx(o),'p1')).rejects.toBeInstanceOf(ConflictError)
  })
  it('rejects foreign BOM lines and draft BOM allocation',async()=>{
    await expect(assertPurchaseDemandAvailable(tx(makeTx()),'p1',[{bomItemId:'foreign',quantity:1}])).rejects.toBeInstanceOf(NotFoundError)
    await expect(assertPurchaseDemandAvailable(tx(makeTx([],undefined,'draft')),'p1',[{bomItemId:'i1',quantity:1}])).rejects.toBeInstanceOf(ConflictError)
  })
  it('allows a quantity reduction even while historical over-allocation remains',async()=>{
    // Demand 1, 4 already allocated. Editing one line from 1 down to 0.5 reduces the total.
    const o=makeTx([row('a','draft','ordered',1),row('b','draft','ordered',1),row('c','draft','ordered',1),row('d','draft','ordered',1)],[{id:'i1',name:'материал',quantity:1}])
    await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity:0.5}],{excludeItemId:'a',allowNotAbovePrevious:1})).resolves.toBeTruthy()
    await expect(assertPurchaseDemandAvailable(tx(o),'p1',[{bomItemId:'i1',quantity:1.5}],{excludeItemId:'a',allowNotAbovePrevious:1})).rejects.toBeInstanceOf(ConflictError)
  })
  it('locks the project BOM row FOR UPDATE and returns its fresh status',async()=>{
    const o=makeTx()
    const locked=await lockProjectBomForUpdate(o as unknown as Prisma.TransactionClient,'p1')
    expect(locked).toEqual({id:'bom1',status:'locked'})
    expect(String(o.$queryRaw.mock.calls[0][0])).toContain('FOR UPDATE')
    expect(o.bOM.findUnique).toHaveBeenCalledWith({where:{projectId:'p1'},select:{id:true}})
  })
})
