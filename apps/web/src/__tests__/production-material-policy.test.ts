import {describe,it,expect} from 'vitest'
import {canConfirmPartnerMaterials,partnerMaterialsReady,canChangeMaterialMode,canIssueProductionMaterials} from '@/lib/db/production-material-policy'
const date=new Date('2026-12-22T00:00:00Z')
describe('production material policy',()=>{
 it.each(['admin','director','supply'])('allows confirmation by %s',role=>expect(canConfirmPartnerMaterials([role])).toBe(true))
 it.each(['manager','technologist','accountant','storekeeper','worker'])('denies confirmation by %s',role=>expect(canConfirmPartnerMaterials([role])).toBe(false))
 it('denies empty roles',()=>expect(canConfirmPartnerMaterials([])).toBe(false))
 it('requires separate partner materials confirmation',()=>{expect(partnerMaterialsReady('partner_materials',null)).toBe(false);expect(partnerMaterialsReady('partner_materials',date)).toBe(true);expect(partnerMaterialsReady('our_materials',null)).toBe(true)})
 it('blocks mode change after either confirmation or issue',()=>{expect(canChangeMaterialMode(null,null,false)).toBe(true);expect(canChangeMaterialMode(date,null,false)).toBe(false);expect(canChangeMaterialMode(null,date,false)).toBe(false);expect(canChangeMaterialMode(null,null,true)).toBe(false)})
 it.each(['planning','paused','completed','cancelled','unknown'])('denies issue in %s',status=>expect(canIssueProductionMaterials({status,materialMode:'our_materials',materialsReceivedAt:date})).toBe(false))
 it('requires own materials and receipt for active issue',()=>{expect(canIssueProductionMaterials({status:'active',materialMode:'our_materials',materialsReceivedAt:date})).toBe(true);expect(canIssueProductionMaterials({status:'active',materialMode:'partner_materials',materialsReceivedAt:date})).toBe(false);expect(canIssueProductionMaterials({status:'active',materialMode:'our_materials',materialsReceivedAt:null})).toBe(false)})
})
