import {it,expect,vi} from 'vitest'
import {parseTrigger} from '@/lib/org/graph-trigger-input'
const session=vi.hoisted(()=>({id:'boss',roleCodes:['director']}))
const tx=vi.hoisted(()=>({orgProcessGraphVersion:{findUnique:vi.fn()},dealStage:{findUnique:vi.fn()},user:{findFirst:vi.fn()},orgProcessGraphTrigger:{create:vi.fn()}}))
vi.mock('@/lib/auth/session',()=>({getSession:async()=>session}))
vi.mock('@/lib/db/prisma',()=>({prisma:{$transaction:async(fn:(t:typeof tx)=>unknown)=>fn(tx)}}))
import {POST} from '@/app/api/org/graph-triggers/route'
const stage={kind:'stage',versionId:'v',actorId:'boss',enabled:true,stageId:'s'}
const schedule={kind:'schedule',versionId:'v',actorId:'boss',enabled:true,nextAt:'2030-01-01T00:00:00Z',intervalMinutes:60}
const post=(body:object)=>POST(new Request('http://localhost/api/org/graph-triggers',{method:'POST',body:JSON.stringify(body)}))
it('normalizes stage and schedule rules',()=>{expect(parseTrigger(stage)).toMatchObject({stageId:'s',nextAt:null});expect(parseTrigger(schedule)).toMatchObject({stageId:null,nextAt:new Date(schedule.nextAt),intervalMinutes:60})})
it.each([0,-1,1.5,525601,'60',null])('rejects invalid interval %s',intervalMinutes=>expect(()=>parseTrigger({...schedule,intervalMinutes})).toThrow())
it.each([{...stage,nextAt:schedule.nextAt},{...schedule,stageId:'s'},{...schedule,nextAt:'2030-02-31T00:00:00Z'},{...stage,enabled:'true'},{...stage,actorId:''}])('rejects malformed rule %#',b=>expect(()=>parseTrigger(b)).toThrow())
it('denies non-management actor',async()=>{session.roleCodes=['installer'];expect((await post({...stage,action:'create'})).status).toBeGreaterThanOrEqual(400);expect(tx.orgProcessGraphTrigger.create).not.toHaveBeenCalled();session.roleCodes=['director']})
it('validates referenced version, stage and actor before creating',async()=>{
 tx.orgProcessGraphVersion.findUnique.mockResolvedValue(null)
 expect((await post({...stage,action:'create'})).status).toBe(400)
 tx.orgProcessGraphVersion.findUnique.mockResolvedValue({id:'v'})
 tx.dealStage.findUnique.mockResolvedValue(null)
 expect((await post({...stage,action:'create'})).status).toBe(400)
 tx.dealStage.findUnique.mockResolvedValue({id:'s'})
 tx.user.findFirst.mockResolvedValue(null)
 expect((await post({...stage,action:'create'})).status).toBe(400)
 tx.user.findFirst.mockResolvedValue({id:'boss'})
 tx.orgProcessGraphTrigger.create.mockResolvedValue({id:'r'})
 expect((await post({...stage,action:'create'})).status).toBe(201)
 expect(tx.orgProcessGraphTrigger.create).toHaveBeenCalledWith({data:parseTrigger(stage)})
})
