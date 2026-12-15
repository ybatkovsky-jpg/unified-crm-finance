import {describe,it,expect} from 'vitest'
import {offerInput,validateVersionContent,mutationStatus} from '@/lib/db/offer-validation'
describe('E03-03 validation',()=>{
  it.each([{amount:-1},{amount:1.001},{amount:NaN},{amount:Infinity},{amount:'1'},{amount:1e13},{status:'arbitrary'},{validUntil:'2026-02-30'},{validUntil:'invalid'},{title:' '},{notes:42},{currency:'USD'},null,[]])('rejects invalid input %j',body=>{
    for(const create of [false,true]){try{offerInput(body,create);throw Error('accepted invalid input')}catch(e){expect(mutationStatus(e)).toBe(400)}}
  })
  it.each(['number','version','dealId'])('protects %s',key=>{
    try{offerInput({[key]:'forged'});throw Error('accepted protected field')}catch(e){expect(mutationStatus(e)).toBe(409)}
  })
  it('preserves defaults and exact decimal boundary',()=>{
    const d=offerInput({},true)
    expect(d.status).toBe('draft')
    expect(d.amount).toBe(0)
    expect(Math.abs((d.validUntil as Date).getTime()-Date.now()-30*86400000)).toBeLessThan(1000)
    expect(String(offerInput({amount:9999999999999.99}).amount)).toBe('9999999999999.99')
    expect(offerInput({validUntil:null,notes:null})).toEqual({validUntil:null,notes:null})
  })
  it.each(['',' ',42,null,{},'x'.repeat(1000001)])('rejects invalid contract content',content=>expect(()=>validateVersionContent(content)).toThrow())
  it('maps database conflicts',()=>{expect(mutationStatus({code:'P2002'})).toBe(409);expect(mutationStatus({code:'P2034'})).toBe(409);expect(mutationStatus(new SyntaxError())).toBe(400)})
})
