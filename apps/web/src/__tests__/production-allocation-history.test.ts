import {describe,it,expect} from 'vitest'
import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
const migration=readFileSync(resolve(process.cwd(),'prisma/migrations/20261223123000_production_allocation_history/migration.sql'),'utf8')
const schema=readFileSync(resolve(process.cwd(),'prisma/schema.prisma'),'utf8')
const service=readFileSync(resolve(process.cwd(),'src/lib/db/production-allocation.ts'),'utf8')
// Static contract tests complement, not replace, the PostgreSQL live behavioral suite.
describe('allocation audit migration contract',()=>{
 it('records creation with authenticated allocation creator',()=>{
  expect(migration).toContain('NEW."quantityMicros",NEW."createdBy",\'CREATE\'')
  expect(migration).toContain('"beforeQuantityMicros" IS NULL')
 })
 it('records old and new quantities with update actor',()=>{
  expect(migration).toContain('OLD."quantityMicros",NEW."quantityMicros",NEW."updatedBy",\'UPDATE\'')
 })
 it('skips unchanged quantities and service replay precedes upsert',()=>{
  expect(migration).toContain('NEW."quantityMicros" IS DISTINCT FROM OLD."quantityMicros"')
  expect(service.indexOf('replayed:true')).toBeGreaterThan(-1)
  expect(service.indexOf('replayed:true')).toBeLessThan(service.indexOf('productionMaterialAllocation.upsert'))
 })
 it('uses a synchronous trigger in the allocation transaction',()=>{
  expect(migration).toContain('AFTER INSERT OR UPDATE')
  expect(migration).toContain('FOR EACH ROW EXECUTE FUNCTION crm_d_allocation_history_append()')
  expect(migration.trim().startsWith('BEGIN;')).toBe(true)
  expect(migration.trim().endsWith('COMMIT;')).toBe(true)
 })
 it('guards direct writes and truncate',()=>{
  expect(migration).toContain('BEFORE INSERT OR UPDATE OR DELETE')
  expect(migration).toContain('BEFORE TRUNCATE')
  expect(migration).toContain('ALLOCATION_HISTORY_IMMUTABLE')
 })
 it('retains allocation identity with restrictive foreign key',()=>{
  expect(migration).toContain('ON DELETE RESTRICT ON UPDATE RESTRICT')
  expect(schema).toContain('onDelete: Restrict, onUpdate: Restrict')
 })
 it('does not backfill and uses matching short index name',()=>{
  expect(migration.slice(0,migration.indexOf('CREATE FUNCTION crm_d_allocation_history_append'))).not.toMatch(/INSERT INTO "ProductionMaterialAllocationHistory"/)
  const name='allocation_history_production_bom_id_idx'
  expect(Buffer.byteLength(name)).toBeLessThanOrEqual(63)
  expect(migration).toContain('CREATE INDEX "'+name+'"')
  expect(schema).toContain('map: "'+name+'"')
 })
})
