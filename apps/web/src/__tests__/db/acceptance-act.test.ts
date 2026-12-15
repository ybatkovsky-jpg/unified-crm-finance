import {describe,it,expect,vi} from 'vitest'
vi.mock('@/lib/auth/session',()=>({getSession:vi.fn()}))
import {actFields,signFields,signerTypeFromContactType} from '@/lib/db/acceptance-act'
describe('acceptance act input',()=>{
 it('derives signer type from contact',()=>{expect(signerTypeFromContactType('company')).toBe('legal');expect(signerTypeFromContactType('person')).toBe('individual')})
 it('rejects invalid create fields',()=>{for(const b of [{signerType:'bad'},{signMethod:'bad'},{actFileId:5},{notes:5},{status:'signed'}])expect(()=>actFields(b,true)).toThrow()})
 it('rejects direct status and signer changes',()=>{for(const b of [{status:'signed'},{signedById:'fake'},{signedAt:'2099-01-01'},{signerType:'legal'}])expect(()=>actFields(b)).toThrow();expect(actFields({signMethod:'paper'})).toEqual({signMethod:'paper'})})
 it('ignores legacy signer ID and validates sign method',()=>{expect(signFields({signedById:'fake',signMethod:'edo'})).toEqual({signMethod:'edo'});expect(()=>signFields({signMethod:'bad'})).toThrow();expect(()=>signFields({signedAt:'2099-01-01'})).toThrow()})
})
