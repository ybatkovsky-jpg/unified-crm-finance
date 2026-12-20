import {describe,it,expect,vi} from 'vitest'
vi.mock('@/lib/db/prisma',()=>({prisma:{}}))
import {validateCheckedItems} from '@/lib/db/tasks'
import {safeInstructionHref} from '@/components/task-checklist'
describe('checkedItems validation',()=>{
 it.each([null,{},'0',[0,0],[-1],[2],[0.5],['0']].map(items=>({items})))('rejects invalid selection %j',({items})=>{
  expect(()=>validateCheckedItems(['a','b'],items)).toThrow('Invalid checkedItems')
 })
 it('requires checklist even for empty selection',()=>{
  expect(()=>validateCheckedItems([],[])).toThrow()
 })
 it('accepts empty and valid unique indices',()=>{
  expect(()=>validateCheckedItems(['a','b'],[])).not.toThrow()
  expect(()=>validateCheckedItems(['a','b'],[1,0])).not.toThrow()
 })
})
describe('instruction link safety',()=>{
 it.each(['javascript:alert(1)','data:text/html,test','//evil.test','/\\evil.test','https://','ftp://example.com','opaque-id'])('rejects %s',value=>{
  expect(safeInstructionHref(value)).toBeNull()
 })
 it.each(['/learning/abc','https://example.com/abc','http://example.com/abc'])('allows %s',value=>{
  expect(safeInstructionHref(value)).toBe(value)
 })
})
