import { expect, it } from 'vitest'
import { parseStatementBytes } from '@/lib/finance/statement-parser'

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
