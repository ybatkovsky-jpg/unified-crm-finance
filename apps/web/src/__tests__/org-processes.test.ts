import { describe, expect, it } from 'vitest'
import { parseDefinition } from '@/lib/db/org-processes'
const step = { title: 'Проверить комплектность', functionId: 'mount', hours: 24 }
describe('manual process definitions', () => {
  it('preserves sequential order', () => expect(parseDefinition([step, {...step,title:'Монтаж'}]).map(s=>s.title)).toEqual([step.title,'Монтаж']))
  it('trims fields', () => expect(parseDefinition([{...step,title:' Test '}])[0].title).toBe('Test'))
  it.each([0,-1,721,1.5,'24',null])('rejects invalid duration %s', hours => expect(()=>parseDefinition([{...step,hours}])).toThrow())
  it('rejects empty process', () => expect(()=>parseDefinition([])).toThrow())
  it('rejects missing function', () => expect(()=>parseDefinition([{...step,functionId:''}])).toThrow())
  it('rejects oversized process', () => expect(()=>parseDefinition(Array(31).fill(step))).toThrow())
})
