import { describe, expect, it } from 'vitest'
import { allowedStatus, editable, incompleteFactoryStages, knownStatus, templateCode } from '@/lib/db/production-policy'

const expected: Record<string,string[]> = {
  planning:['planning','active'], active:['active','paused','completed'],
  paused:['paused','active'], completed:[], cancelled:[]
}
describe('03C.1 production lifecycle',()=>{
  for(const [from,targets] of Object.entries(expected)){
    for(const to of Object.keys(expected)){
      it(from+' -> '+to,()=>expect(allowedStatus(from,to)).toBe(targets.includes(to)))
    }
  }
  it('fails closed on malformed or historical states',()=>{
    for(const s of ['__proto__','constructor','unknown','',null,true,42]){
      expect(knownStatus(s)).toBe(false)
      expect(allowedStatus('active',s)).toBe(false)
      expect(editable(String(s))).toBe(false)
    }
  })
  const codes=['ZAKAZ_MATERIALOV','POSTUPLENIE','RASKROY','POLIROVKA','KONTROL_KACHESTVA','UPAKOVKA']
  const rows=codes.map(code=>({code,status:'completed',completedAt:new Date()}))
  it('requires the complete template and leaves logistics to project records',()=>{
    expect(incompleteFactoryStages([])).toEqual(codes)
    expect(incompleteFactoryStages([...rows,...['DOSTAVKA','MONTAZH','EXTRA'].map(code=>({code,status:'pending'}))])).toEqual([])
    for(const c of [...codes,'DOSTAVKA','MONTAZH'])expect(templateCode(' '+c.toLowerCase())).toBe(true)
    expect(templateCode('EXTRA')).toBe(false)
  })
  for(const code of codes)it('rejects missing, duplicate, pending, blocked or undated '+code,()=>{
    const others=rows.filter(r=>r.code!==code)
    expect(incompleteFactoryStages(others)).toEqual([code])
    expect(incompleteFactoryStages([...rows,...rows.filter(r=>r.code===code)])).toEqual([code])
    for(const status of ['pending','active','blocked','completed']){
      expect(incompleteFactoryStages([...others,{code,status,completedAt:null}])).toEqual([code])
    }
  })
})
