import {it,expect} from 'vitest'
import {installationKpi,validTargets} from '@/lib/org/installation-kpi'
const week=new Date('2030-01-07T00:00:00Z')
const row=(due:string,status='completed',actual:string|null=due)=>({status,actualEndDate:actual?new Date(actual):null,deadlineHistory:[{agreedDue:new Date(due),recordedAt:new Date('2029-12-01')}]})
it('includes start and excludes end of week',()=>expect(installationKpi([row('2030-01-07T00:00:00Z'),row('2030-01-14T00:00:00Z'),row('2030-01-06T23:59:59Z')],week)).toEqual({total:1,onTime:1,missing:0,percent:100}))
it('counts late and unfinished, excludes cancelled',()=>expect(installationKpi([row('2030-01-08'),row('2030-01-08','completed','2030-01-09'),row('2030-01-08','started',null),row('2030-01-08','cancelled',null)],week)).toMatchObject({total:3,onTime:1,percent:100/3}))
it('empty denominator is null',()=>expect(installationKpi([row('2030-01-08','cancelled')],week).percent).toBeNull())
it('reports missing deadline separately',()=>expect(installationKpi([{status:'planned',actualEndDate:null,deadlineHistory:[]}],week)).toEqual({total:0,onTime:0,missing:1,percent:null}))
it('later agreement does not rewrite baseline',()=>{const r=row('2030-01-08','completed','2030-01-09');r.deadlineHistory.push({agreedDue:new Date('2030-01-10'),recordedAt:new Date('2030-01-08')});expect(installationKpi([r],week).percent).toBe(0)})
it.each([[95,80,true],[100,0,true],[80,95,false],[101,80,false],[95,-1,false],[95.5,80,false],['95',80,false]])('validates targets %s %s',(t,m,ok)=>expect(validTargets(t,m)).toBe(ok))
