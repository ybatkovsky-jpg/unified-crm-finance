import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest } from 'next/server'
const mocks = vi.hoisted(()=>({session:vi.fn(),allowed:vi.fn(),forecast:vi.fn(),importOccurrences:vi.fn()}))
vi.mock('@/lib/auth/session',()=>({getSession:mocks.session}))
vi.mock('@/lib/auth/permissions',()=>({isAdminOrDirector:mocks.allowed}))
vi.mock('@/lib/db/task-templates',()=>({taskTemplates:{forecast:mocks.forecast,importOccurrences:mocks.importOccurrences}}))
import { POST as forecast } from '@/app/api/org/templates/forecast/route'
import { POST as importDates } from '@/app/api/org/templates/import/route'
const req = (body:unknown)=>new NextRequest('http://localhost/api/org/templates',{method:'POST',body:JSON.stringify(body)})
describe('template planning API',()=>{
  beforeEach(()=>{vi.resetAllMocks();mocks.session.mockResolvedValue({userId:'director'});mocks.allowed.mockReturnValue(true)})
  it.each([forecast,importDates])('rejects anonymous requests',async handler=>{
    mocks.session.mockResolvedValue(null)
    expect((await handler(req({}))).status).toBe(401)
  })
  it.each([forecast,importDates])('rejects unauthorized roles',async handler=>{
    mocks.allowed.mockReturnValue(false)
    expect((await handler(req({}))).status).toBe(403)
  })
  it('rejects missing forecast range',async()=>{
    expect((await forecast(req({templateId:'t'}))).status).toBe(400)
    expect(mocks.forecast).not.toHaveBeenCalled()
  })
  it('rejects non-string import dates',async()=>{
    expect((await importDates(req({templateId:'t',plannedDates:[123]}))).status).toBe(400)
    expect(mocks.importOccurrences).not.toHaveBeenCalled()
  })
  it('dispatches forecast without importing',async()=>{
    mocks.forecast.mockResolvedValue([])
    const response=await forecast(req({templateId:'t',from:'2026-12-21',to:'2026-12-27'}))
    expect(response.status).toBe(200)
    expect(mocks.forecast).toHaveBeenCalledWith('t',new Date('2026-12-21'),new Date('2026-12-27'))
    expect(mocks.importOccurrences).not.toHaveBeenCalled()
  })
  it('returns actual imported count',async()=>{
    mocks.importOccurrences.mockResolvedValue(0)
    const response=await importDates(req({templateId:'t',plannedDates:['2026-12-21']}))
    expect(await response.json()).toEqual({created:0})
    expect(mocks.importOccurrences).toHaveBeenCalledWith('t',[new Date('2026-12-21')])
  })
})
