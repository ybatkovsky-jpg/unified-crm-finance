import { expect,it } from 'vitest'
import { chooseInvoiceCandidate } from '@/lib/finance/matching-engine'
import { bankExternalId,bankRowsOverlap,bankOverlapIndex,sameIdentifiedStatement } from '@/lib/finance/bank-identity'
import { bankStoredAmount,parseBankKopecks } from '@/lib/finance/bank-money'
const invoice=(id:string,totalAmount:number,amounts:number[]=[],status='approved',paidAt:Date|null=null)=>({id,totalAmount,Transaction:amounts.map(amount=>({amount})),status,paidAt})
it('matches unique exact residual after multiple partial payments',()=>{
 expect(chooseInvoiceCandidate(31n,[invoice('partial',0.61,[0.1,0.2]),invoice('near',0.32)],true)).toMatchObject({invoiceId:'partial',confidence:1,method:'inn+remaining',candidateInvoiceIds:['partial']})
})
it('does not use one percent amount tolerance',()=>{
 expect(chooseInvoiceCandidate(10000n,[invoice('near',100.01)],true)).toMatchObject({invoiceId:null,confidence:0.4,method:'partial_manual'})
 expect(chooseInvoiceCandidate(10000n,[invoice('near',99.99)],true)).toMatchObject({invoiceId:null,confidence:0})
})
it('equal candidates remain ambiguous regardless of order',()=>{
 const rows=[invoice('z',0.3),invoice('a',0.5,[0.2])]
 expect(chooseInvoiceCandidate(30n,rows,true)).toEqual({invoiceId:null,candidateInvoiceIds:['a','z'],confidence:0,method:'ambiguous'})
 expect(chooseInvoiceCandidate(30n,rows.reverse(),true).candidateInvoiceIds).toEqual(['a','z'])
})
it('excludes cancelled, fully paid and inconsistent historical markers',()=>{
 expect(chooseInvoiceCandidate(30n,[invoice('cancel',0.3,[],'cancelled'),invoice('paid',0.3,[0.1,0.2],'approved',new Date()),invoice('bad',0.3,[],'paid',new Date())],true)).toMatchObject({invoiceId:null,candidateInvoiceIds:[]})
})
it('amount-only evidence is weak, not an automatic suggestion',()=>{
 expect(chooseInvoiceCandidate(30n,[invoice('a',0.3)],false)).toMatchObject({invoiceId:'a',confidence:0.5,method:'remaining'})
})
it('exact large amount matching and storage overflow',()=>{
 expect(chooseInvoiceCandidate(1n,[invoice('a',9999999999999.99,[9999999999999.98])],true).invoiceId).toBe('a')
 expect(parseBankKopecks('9 999 999 999 999,99')).toBe(999999999999999n)
 expect(()=>bankStoredAmount(1000000000000000n)).toThrow()
})
const row=(externalId:string|null,amount=0.1)=>({externalId,amount,transactionDate:new Date('2095-02-01'),direction:'outgoing',counterpartyAccount:'40702810000000000002',counterpartyInn:'1234567890',counterpartyName:'A',paymentPurpose:'test'})
it('preserves canonical identity independent of statement ordering and checks exact evidence',()=>{
 const rows=[row('1'),row('2',0.2)]
 expect(sameIdentifiedStatement('acct',rows,'acct',[...rows].reverse())).toBe(true)
 expect(sameIdentifiedStatement('acct',rows,'acct',[row('1'),row('2',0.21)])).toBe(false)
 expect(bankExternalId('acct',rows[0])).not.toBe(bankExternalId('acct',rows[1]))
 expect(bankRowsOverlap('acct',rows[0],'other',rows[0])).toBe(false)
})
it('weak duplicates are flagged not merged, different document numbers are independent',()=>{
 const a=row(null)
 expect(sameIdentifiedStatement(null,[a],null,[a])).toBe(false)
 expect(bankRowsOverlap(null,a,null,a)).toBe(true)
 expect(bankRowsOverlap('acct',row('1'),'acct',row('2'))).toBe(false)
 const idx=bankOverlapIndex([{account:null,row:a},{account:'acct',row:row('1')}])
 expect(idx.has('acct',a)).toBe(true)
 expect(idx.has('acct',row('1'))).toBe(true)
 expect(idx.has('other',row('1'))).toBe(false)
})

it('changed amount with same document evidence requires review, not automatic merge',()=>{
 const a=row('1',0.1),b=row('1',0.11)
 expect(bankRowsOverlap('acct',a,'acct',b)).toBe(true)
 expect(bankOverlapIndex([{account:'acct',row:a}]).has('acct',b)).toBe(true)
 expect(sameIdentifiedStatement('acct',[a],'acct',[b])).toBe(false)
})
