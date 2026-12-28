import {vi} from 'vitest'
vi.hoisted(()=>{process.env.AUTH_SECRET ||= 'unit-test-only-production-secret-not-for-runtime'})
import {describe,it,expect} from 'vitest'
import {selectIssueReservations} from '../lib/db/warehouse'
const rows=[
 {id:'shared',bomItemId:'b',projectId:'p',productionId:null},
 {id:'foreign',bomItemId:'b',projectId:'p',productionId:'other'},
 {id:'own',bomItemId:'b',projectId:'p',productionId:'mine'},
 {id:'manual',bomItemId:null,projectId:null,productionId:null},
 {id:'other-project',bomItemId:'b',projectId:'q',productionId:null},
 {id:'other-bom',bomItemId:'c',projectId:'p',productionId:'mine'}
]
describe('production issue reservation isolation',()=>{
 it('prioritizes own then shared, excludes foreign and manual',()=>expect(selectIssueReservations(rows,'b','p','mine').map(r=>r.id)).toEqual(['own','shared']))
 it('generic issue cannot consume any production allocation',()=>expect(selectIssueReservations(rows,'b','p').map(r=>r.id)).toEqual(['shared']))
 it('does not mutate the input order',()=>{selectIssueReservations(rows,'b','p','mine');expect(rows[0].id).toBe('shared')})
})
