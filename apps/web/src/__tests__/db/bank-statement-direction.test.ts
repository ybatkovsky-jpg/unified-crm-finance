import { expect, it } from 'vitest'
import { parseStatementBytes,parseStatement } from '@/lib/finance/statement-parser'

it('определяет направление по расчётному счёту и сохраняет именно контрагента', () => {
  const contents = [
    '1CClientBankExchange',
    'Кодировка=UTF-8',
    'СекцияРасчСчет',
    'РасчСчет=40702810000000000001',
    'ДатаКонца=12.12.2026',
    'КонецРасчСчет',
    'СекцияДокумент=Платежное поручение',
    'Номер=555',
    'Сумма=60',
    'Плательщик=ПРО Мебель',
    'ПлательщикИНН=1234567890',
    'ПлательщикСчет=40702810000000000001',
    'Получатель=Партнёр',
    'ПолучательИНН=9876543210',
    'ПолучательСчет=40702810000000000002',
    'КонецДокумента',
    'КонецФайла',
  ].join('\n')

  const parsed = parseStatementBytes(new TextEncoder().encode(contents))
  expect(parsed.transactions).toMatchObject([{
    direction: 'outgoing',
    amount: 60,
    documentNumber: '555',
    counterpartyName: 'Партнёр',
    counterpartyInn: '9876543210',
    counterpartyAccount: '40702810000000000002',
  }])
})

it('exactly totals signed table rows including outgoing negative amounts',()=>{
 const parsed=parseStatement('12.12.2026;A;one;0,10\n12.12.2026;B;two;0.20\n12.12.2026;C;three;-0.31')
 expect(parsed).toMatchObject({totalIncome:0.3,totalExpense:0.31})
 expect(parsed.transactions.map(t=>[t.direction,t.amount])).toEqual([['incoming',0.1],['incoming',0.2],['outgoing',0.31]])
})
it.each(['0.001','1oops','1e2','Infinity','10000000000000'])('rejects invalid bank money %s',amount=>{
 expect(()=>parseStatement('12.12.2026;A;p;'+amount)).toThrow()
})
it('preserves maximum storage amount and refuses statement overflow',()=>{
 expect(parseStatement('12.12.2026;A;p;9999999999999.99').totalIncome).toBe(9999999999999.99)
 expect(()=>parseStatement('12.12.2026;A;p;9999999999999.99\n12.12.2026;A;q;0.01')).toThrow(/Decimal/)
})
