import {describe,it,expect,vi} from 'vitest'
vi.mock('@/lib/db/warehouse',()=>({warehouse:{applyTransaction:vi.fn()}}))
import {reserveLine,releaseRequestReservations} from '@/lib/db/warehouse-reservations'
import {warehouse} from '@/lib/db/warehouse'
import type {Prisma} from '@prisma/client'
const line={id:'line',quantity:5,bomItemId:'part'}
const make=()=>({
 $queryRaw:vi.fn(),bOMItem:{findUnique:vi.fn().mockResolvedValue({unit:'шт',article:'A',BOM:{projectId:'p'}})},
 warehouseItem:{findUnique:vi.fn().mockResolvedValue({unit:'шт',article:'A',availableQty:5})},
 warehouseReservation:{findUnique:vi.fn().mockResolvedValue(null),create:vi.fn().mockResolvedValue({id:'r'}),update:vi.fn(),findMany:vi.fn().mockResolvedValue([]),findUniqueOrThrow:vi.fn()}
})
describe('addressed reservation',()=>{
 it('rejects negative quantity',async()=>{const t=make();await expect(reserveLine(t as unknown as Prisma.TransactionClient,line,'p','w',-1)).rejects.toThrow();expect(t.$queryRaw).not.toHaveBeenCalled()})
 it('passes positive quantity and same transaction',async()=>{const t=make();await reserveLine(t as unknown as Prisma.TransactionClient,line,'p','w',3);expect(t.$queryRaw.mock.calls[0][0].join('')).toContain("pg_advisory_xact_lock(hashtext('crm-user-administration'))");expect(t.$queryRaw.mock.calls[1][0].join('')).toContain('pg_advisory_xact_lock_shared(19261216,45)');expect(t.$queryRaw.mock.calls[2][0].join('')).toContain('FROM "WarehouseItem"');expect(warehouse.applyTransaction).toHaveBeenCalledWith('w',expect.objectContaining({type:'reserve',quantity:3,reservationId:'r'}),t);expect(t.warehouseReservation.update).toHaveBeenCalledWith({where:{id:'r'},data:{remaining:3}})})
 it('rejects duplicate line',async()=>{const t=make();t.warehouseReservation.findUnique.mockResolvedValue({id:'r'});await expect(reserveLine(t as unknown as Prisma.TransactionClient,line,'p','w',3)).rejects.toThrow();expect(t.warehouseReservation.create).not.toHaveBeenCalled()})
 it('does not release exhausted reservation',async()=>{const t=make();t.warehouseReservation.findMany.mockResolvedValue([{id:'r',warehouseItemId:'w'}]);t.warehouseReservation.findUniqueOrThrow.mockResolvedValue({remaining:0});vi.mocked(warehouse.applyTransaction).mockClear();await releaseRequestReservations(t as unknown as Prisma.TransactionClient,['line']);expect(warehouse.applyTransaction).not.toHaveBeenCalled()})
})
