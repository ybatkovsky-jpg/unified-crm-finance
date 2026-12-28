import { NextRequest } from 'next/server'
import { beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  liveSession: vi.fn(),
  findProject: vi.fn(),
  findManyProductions: vi.fn(),
  create: vi.fn(),
  findProduction: vi.fn(),
  update: vi.fn(),
  queryRaw: vi.fn(),
  readiness: vi.fn(),
  partner: vi.fn(),
  createIdempotent: vi.fn(),
  processOutbox: vi.fn(),
}))

vi.mock('@/lib/auth/session', () => ({ getSession: mocks.session, getSessionForUpdate: mocks.liveSession }))
vi.mock('@/lib/db/prisma', () => {
 const tx={counterparty:{findFirst:mocks.partner},project:{findFirst:mocks.findProject},production:{findMany:mocks.findManyProductions,findFirst:mocks.findProduction,update:({where,data}:any)=>mocks.update(where.id,data)},$queryRaw:mocks.queryRaw}
 return {prisma:{...tx,$transaction:async(fn:any)=>fn(tx)}}
})
vi.mock('@/lib/db/projects', () => ({ getProjectManagerId: async () => 'manager-1' }))
vi.mock('@/lib/db/production-readiness-query',()=>({readProductionReadiness:mocks.readiness}))
vi.mock('@/lib/db/order-kickoff', () => ({ requireOrderKickoff: vi.fn() }))
vi.mock('@/lib/db/production', () => ({
  productions: { create: mocks.create, findUnique: mocks.findProduction, update: mocks.update },
}))
vi.mock('@/lib/db/production-integrity', () => ({
  createProductionIdempotent: mocks.createIdempotent,
  processProductionOutbox: mocks.processOutbox,
}))

import { GET, POST } from '@/app/api/projects/[id]/productions/route'
import { PATCH } from '@/app/api/productions/[id]/route'

function request(method: 'POST' | 'PATCH', body: object) {
  return new NextRequest('http://localhost/api/test', {
    method,
    body: JSON.stringify(body),
  })
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.readiness.mockResolvedValue({productionFullyCovered:false})
  mocks.session.mockResolvedValue({ id: 'admin-1', roleCodes: ['admin'] })
  mocks.liveSession.mockImplementation(() => mocks.session())
  mocks.findProject.mockResolvedValue({ id: 'project-1', managerId: 'manager-1' })
  mocks.findProduction.mockResolvedValue({
    id: 'production-1',
    projectId: 'project-1',
    status: 'planning',
    materialMode: 'our_materials',
    materialsReceivedAt: null,
    plannedStartDate:null,plannedEndDate:null,
  })
})

it('позволяет администратору создать отдельные наряды с разными сроками и партнёрами', async () => {
  mocks.createIdempotent.mockResolvedValueOnce({ production: { id: 'production-1' }, outboxId: null, replayed: false }).mockResolvedValueOnce({ production: { id: 'production-2' }, outboxId: null, replayed: false })
  const params = { params: Promise.resolve({ id: 'project-1' }) }
  const first = await POST(request('POST', { title: 'Корпус', partnerId: 'partner-1', plannedEndDate: '2026-12-18', idempotencyKey: 'production-order-test-key-0001' }), params)
  const second = await POST(request('POST', { title: 'Столешница', partnerId: 'partner-2', plannedEndDate: '2026-12-20', idempotencyKey: 'production-order-test-key-0002' }), params)

  expect([first.status, second.status]).toEqual([201, 201])
  expect(second.headers.get('Location')).toBe('/api/productions/production-2')
  expect(mocks.createIdempotent).toHaveBeenNthCalledWith(2, expect.objectContaining({
    projectId: 'project-1',
    actorId: 'admin-1',
    idempotencyKey: 'production-order-test-key-0002',
    command: expect.objectContaining({ title: 'Столешница', partnerId: 'partner-2', plannedEndDate: new Date('2026-12-20') }),
  }))
})

it('закрывает создание наряда для менеджера другого заказа', async () => {
  mocks.session.mockResolvedValue({ id: 'manager-2', roleCodes: ['manager_designer'] })
  mocks.findProject.mockResolvedValue(null)
  const response = await POST(request('POST', { title: 'Корпус' }), {
    params: Promise.resolve({ id: 'project-1' }),
  })

  expect(response.status).toBe(404)
  expect(mocks.findProject).toHaveBeenCalledWith({where:{id:'project-1',deletedAt:null,managerId:'manager-2'}})
  expect(mocks.create).not.toHaveBeenCalled()
})

it('не запускает наряд из наших материалов до подтверждения доставки', async () => {
  const response = await PATCH(request('PATCH', { status: 'active' }), {
    params: Promise.resolve({ id: 'production-1' }),
  })

  expect(response.status).toBe(409)
  expect(mocks.update).not.toHaveBeenCalled()
})

it('разрешает запуск после доставки и полного собственного покрытия', async () => {
  mocks.findProduction.mockResolvedValue({
    id: 'production-1',
    projectId: 'project-1',
    status: 'planning',
    materialMode: 'our_materials',
    materialsReceivedAt: new Date(),
  })
  mocks.readiness.mockResolvedValue({productionFullyCovered:true})
  mocks.update.mockResolvedValue({ id: 'production-1',projectId:'project-1' })
  const response = await PATCH(request('PATCH', { status: 'active' }), {
    params: Promise.resolve({ id: 'production-1' }),
  })

  expect(response.status).toBe(200)
  expect(mocks.update).toHaveBeenCalledWith('production-1', expect.objectContaining({
    status: 'active',
    actualStartDate: expect.any(Date),
  }))
})

it('denies a role-wide production write before looking up the object',async()=>{
 mocks.session.mockResolvedValue({id:'tech',roleCodes:['technologist']})
 const r=await POST(request('POST',{title:'Нет права'}),{params:Promise.resolve({id:'project-1'})})
 expect(r.status).toBe(403);expect(mocks.findProject).not.toHaveBeenCalled();expect(mocks.create).not.toHaveBeenCalled()
})

it('rejects delivered but partially covered own demand',async()=>{
 mocks.findProduction.mockResolvedValue({id:'production-1',projectId:'project-1',status:'planning',materialMode:'our_materials',materialsReceivedAt:new Date()})
 const r=await PATCH(request('PATCH',{status:'active'}),{params:Promise.resolve({id:'production-1'})})
 expect(r.status).toBe(409);expect(mocks.update).not.toHaveBeenCalled()
})
it('rejects partner activation with date confirmation only',async()=>{
 mocks.findProduction.mockResolvedValue({id:'production-1',projectId:'project-1',status:'planning',materialMode:'partner_materials',partnerId:'partner-1',partnerConfirmedAt:new Date(),partnerMaterialsConfirmedAt:null})
 const r=await PATCH(request('PATCH',{status:'active'}),{params:Promise.resolve({id:'production-1'})})
 expect(r.status).toBe(409);expect(mocks.update).not.toHaveBeenCalled()
})
it('allows confirmed partner activation without own allocation',async()=>{
 mocks.findProduction.mockResolvedValue({id:'production-1',projectId:'project-1',status:'planning',materialMode:'partner_materials',partnerId:'partner-1',partnerMaterialsConfirmedAt:new Date()})
 mocks.update.mockResolvedValue({id:'production-1',projectId:'project-1'})
 const r=await PATCH(request('PATCH',{status:'active'}),{params:Promise.resolve({id:'production-1'})})
 expect(r.status).toBe(200);expect(mocks.readiness).not.toHaveBeenCalled()
})
it('rejects combined partner confirmation and activation',async()=>{
 const r=await PATCH(request('PATCH',{status:'active',partnerMaterialsConfirmed:true}),{params:Promise.resolve({id:'production-1'})})
 expect(r.status).toBe(400);expect(mocks.update).not.toHaveBeenCalled()
})

it('denies revoked session before production mutation',async()=>{
 mocks.liveSession.mockResolvedValue(null)
 const r=await PATCH(request('PATCH',{status:'active'}),{params:Promise.resolve({id:'production-1'})})
 expect(r.status).toBe(401);expect(mocks.update).not.toHaveBeenCalled()
})
it('denies supply activation after live demotion',async()=>{
 mocks.liveSession.mockResolvedValue({id:'admin-1',roleCodes:['supply']})
 const r=await PATCH(request('PATCH',{status:'active'}),{params:Promise.resolve({id:'production-1'})})
 expect(r.status).toBe(403);expect(mocks.update).not.toHaveBeenCalled()
})
it('rejects mixed material and leadership fields for supply',async()=>{
 mocks.session.mockResolvedValue({id:'supply-1',roleCodes:['supply']})
 const r=await PATCH(request('PATCH',{materialsReceived:true,notes:'forbidden'}),{params:Promise.resolve({id:'production-1'})})
 expect(r.status).toBe(403);expect(mocks.update).not.toHaveBeenCalled()
})

const collectionParams=()=>({params:Promise.resolve({id:'project-1'})})
const collectionGet=()=>GET(new NextRequest('http://localhost/api/test'),collectionParams())
const collectionPost=(body:object)=>POST(request('POST',{title:'E4',idempotencyKey:'production-order-test-key-0003',...body}),collectionParams())

it('installer can list own production but cannot create',async()=>{
 mocks.session.mockResolvedValue({id:'installer-1',roleCodes:['installer']})
 mocks.findProject.mockResolvedValue({id:'project-1',managerId:'installer-1'})
 mocks.findManyProductions.mockResolvedValue([{id:'production-1'}])
 expect((await collectionGet()).status).toBe(200)
 expect(mocks.findManyProductions).toHaveBeenCalledWith(expect.objectContaining({where:{projectId:'project-1',deletedAt:null,Project:{deletedAt:null,managerId:'installer-1'}}}))
 expect((await collectionPost({})).status).toBe(403)
 expect(mocks.createIdempotent).not.toHaveBeenCalled()
})
it('installer cannot list a foreign project',async()=>{
 mocks.session.mockResolvedValue({id:'installer-1',roleCodes:['installer']})
 mocks.findProject.mockResolvedValue(null)
 expect((await collectionGet()).status).toBe(404)
 expect(mocks.findManyProductions).not.toHaveBeenCalled()
})
it.each(['accountant','storekeeper'])('denies collection read and create to %s',async role=>{
 mocks.session.mockResolvedValue({id:'user-1',roleCodes:[role]})
 expect((await collectionGet()).status).toBe(403)
 expect((await collectionPost({})).status).toBe(403)
 expect(mocks.findManyProductions).not.toHaveBeenCalled()
 expect(mocks.createIdempotent).not.toHaveBeenCalled()
})
it('rejects anonymous collection read and create',async()=>{
 mocks.session.mockResolvedValue(null)
 expect((await collectionGet()).status).toBe(401)
 expect((await collectionPost({})).status).toBe(401)
 expect(mocks.createIdempotent).not.toHaveBeenCalled()
})
it.each(['installer','accountant','technologist','storekeeper'])('denies create after live role changes to %s',async role=>{
 mocks.liveSession.mockResolvedValue({id:'admin-1',roleCodes:[role]})
 mocks.createIdempotent.mockImplementation(async options=>{
  const tx={project:{findFirst:mocks.findProject},$queryRaw:mocks.queryRaw}
  await options.authorizeSession(tx)
  await options.authorize(tx,'project-1')
  throw new Error('Forbidden creation reached persistence')
 })
 expect((await collectionPost({})).status).toBe(403)
 expect(mocks.processOutbox).not.toHaveBeenCalled()
})

describeCalendarParity()
function describeCalendarParity(){
 for(const value of ['2026-02-29','2026-04-31','2026-01-01T00:00:00Z','2026-01-01T00:00:00+10:00',42,true]){
  it('rejects invalid planned date on create and PATCH: '+String(value),async()=>{
   const create=await POST(request('POST',{title:'F2',plannedEndDate:value,idempotencyKey:'f2-calendar-test-key-0001'}),{params:Promise.resolve({id:'project-1'})})
   const patch=await PATCH(request('PATCH',{plannedEndDate:value}),{params:Promise.resolve({id:'production-1'})})
   expect([create.status,patch.status]).toEqual([400,400])
   expect(mocks.createIdempotent).not.toHaveBeenCalled()
   expect(mocks.update).not.toHaveBeenCalled()
  })
 }
 it('rejects a partial PATCH before the persisted start date',async()=>{
  mocks.findProduction.mockResolvedValue({id:'production-1',projectId:'project-1',status:'planning',materialMode:'our_materials',plannedStartDate:new Date('2028-03-01'),plannedEndDate:null})
  const response=await PATCH(request('PATCH',{plannedEndDate:'2028-02-29'}),{params:Promise.resolve({id:'production-1'})})
  expect(response.status).toBe(400)
  expect(mocks.update).not.toHaveBeenCalled()
 })
 it('stores a valid leap date consistently on create and PATCH',async()=>{
  mocks.createIdempotent.mockResolvedValue({production:{id:'production-1'},outboxId:null,replayed:false})
  mocks.update.mockResolvedValue({id:'production-1',projectId:'project-1'})
  const create=await POST(request('POST',{title:'F2',plannedEndDate:'2028-02-29',idempotencyKey:'f2-calendar-test-key-0002'}),{params:Promise.resolve({id:'project-1'})})
  const patch=await PATCH(request('PATCH',{plannedEndDate:'2028-02-29'}),{params:Promise.resolve({id:'production-1'})})
  expect([create.status,patch.status]).toEqual([201,200])
  expect(mocks.createIdempotent).toHaveBeenCalledWith(expect.objectContaining({command:expect.objectContaining({plannedEndDate:new Date('2028-02-29T00:00:00Z')})}))
  expect(mocks.update).toHaveBeenCalledWith('production-1',expect.objectContaining({plannedEndDate:new Date('2028-02-29T00:00:00Z')}))
 })
}

for(const body of [{},{notes:'valid',id:'spoof'},{notes:'valid',attributes:[]},{notes:'valid',attributes:null},{notes:'valid',status:null},{notes:'valid',partnerId:' '},{notes:'valid',partnerId:'missing-partner'}]){
 it('F3 rejects mixed or empty production command '+JSON.stringify(body),async()=>{
  mocks.partner.mockResolvedValue(null)
  const response=await PATCH(request('PATCH',body),{params:Promise.resolve({id:'production-1'})})
  expect(response.status).toBe(400)
  expect(mocks.update).not.toHaveBeenCalled()
 })
}
it('F3 permits valid changed partner',async()=>{
 mocks.partner.mockResolvedValue({id:'partner-1'})
 mocks.update.mockResolvedValue({id:'production-1',projectId:'project-1'})
 const response=await PATCH(request('PATCH',{partnerId:'partner-1'}),{params:Promise.resolve({id:'production-1'})})
 expect(response.status).toBe(200)
 expect(mocks.update).toHaveBeenCalledWith('production-1',expect.objectContaining({partnerId:'partner-1'}))
})
