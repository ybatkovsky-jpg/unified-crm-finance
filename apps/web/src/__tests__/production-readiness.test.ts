import {describe,it,expect} from 'vitest'
import {calculateProductionReadiness as calc} from '@/lib/db/production-readiness'
const line=(required:number)=>[{id:'b',required}]
const row=(micros:number,productionId:string|null='p')=>({bomItemId:'b',micros,productionId})
describe('production readiness micros',()=>{
 it('partial',()=>expect(calc(line(20),[row(5)],[row(10)],'p')[0]).toMatchObject({project:{required:20,writtenOff:5,reserved:10,deficit:5,percent:75},production:{writtenOff:5,ownReserved:10,required:null,deficit:null,percent:null}}))
 it('full',()=>expect(calc(line(20),[row(5)],[row(15)],'p')[0].project).toMatchObject({deficit:0,excess:0,percent:100}))
 it('over',()=>expect(calc(line(20),[row(21)],[row(2)],'p')[0].project).toMatchObject({deficit:0,excess:3,percent:100}))
 it('zero requirement is not readiness proof',()=>expect(calc(line(0),[],[],'p')[0].project).toMatchObject({deficit:0,percent:null}))
 it('empty BOM',()=>expect(calc([],[],[],'p')).toEqual([]))
 it('exact fractional quantities in micros',()=>expect(calc(line(300000),[row(100000)],[row(200000)],'p')[0].project).toMatchObject({deficit:0,percent:100}))
 it('separates shared and foreign coverage without duplicating project demand',()=>{
 const issues=[row(2),row(3,'q'),row(1,null)],reserves=[row(4),row(5,'q'),row(2,null),{...row(100),bomItemId:'other'}]
 const p=calc(line(20),issues,reserves,'p')[0],q=calc(line(20),issues,reserves,'q')[0]
 expect(p.project).toEqual(q.project)
 expect(p.project).toMatchObject({writtenOff:6,reserved:11,deficit:3,percent:85})
 expect(p.production).toMatchObject({writtenOff:2,ownReserved:4,covered:6,required:null})
 expect(q.production).toMatchObject({writtenOff:3,ownReserved:5,covered:8,required:null})
 })
 it.each([-1,0.1,NaN,Infinity,Number.MAX_SAFE_INTEGER+1])('rejects invalid micros %s',n=>{
 expect(()=>calc(line(n),[],[],'p')).toThrow()
 expect(()=>calc(line(1),[row(n)],[],'p')).toThrow()
 })
 it('rejects overflow',()=>expect(()=>calc(line(1),[row(Number.MAX_SAFE_INTEGER)],[row(1)],'p')).toThrow())
 it('rejects duplicate BOM lines',()=>expect(()=>calc([...line(1),...line(1)],[],[],'p')).toThrow())
})
