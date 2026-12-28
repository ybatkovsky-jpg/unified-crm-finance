import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { bankExternalId, bankRowsOverlap } from '@/lib/finance/bank-identity'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })

async function main() {
  const date = new Date('2026-12-01T04:05:06.078Z')
  const statements = await Promise.all(['40702810000000000001', '40702810000000000002', null, ''].map(accountNumber =>
    db.bankStatement.create({ data: { id: randomUUID(), accountNumber, statementDate: date, updatedAt: date } })))
  const base = {
    transactionDate: date, amount: '123.40', direction: 'incoming', externalId: 'DOC "1"',
    counterpartyAccount: null, counterpartyInn: null, counterpartyName: 'ООО «Мебель»\nТест', paymentPurpose: 'Оплата\tдоговор',
    updatedAt: date,
  }
  const variants = [
    { ...base, statementId: statements[0].id },
    { ...base, statementId: statements[0].id, amount: '123.41' },
    { ...base, statementId: statements[1].id },
    { ...base, statementId: statements[2].id },
    { ...base, statementId: statements[3].id },
    { ...base, statementId: statements[0].id, counterpartyName: null },
    { ...base, statementId: statements[0].id, counterpartyName: '' },
    { ...base, statementId: statements[0].id, externalId: null },
    { ...base, statementId: statements[0].id, counterpartyAccount: '044525225', counterpartyInn: '1234567890' },
    { ...base, statementId: statements[0].id, direction: 'outgoing' },
    { ...base, statementId: statements[0].id, amount: '9999999999999.99' },
  ]
  const rows = await Promise.all(variants.map(data => db.bankTransaction.create({
    data: { ...data, id: randomUUID() }, include: { BankStatement: { select: { accountNumber: true } } },
  })))
  for (const row of rows) {
    const actual = await db.$queryRaw<{ key: string | null }[]>`
      SELECT crm_finance_guard.bank_external_id(s."accountNumber", b) AS key
      FROM "BankTransaction" b JOIN "BankStatement" s ON s.id=b."statementId" WHERE b.id=${row.id}`
    assert.equal(actual[0].key, bankExternalId(row.BankStatement.accountNumber, row))
  }
  const expected = new Map(rows.flatMap(a => rows.map(b => [
    a.id + ':' + b.id, bankRowsOverlap(a.BankStatement.accountNumber, a, b.BankStatement.accountNumber, b),
  ] as const)))
  const comparisons = await db.$queryRaw<{ a: string; b: string; overlap: boolean }[]>`
    SELECT a.id AS a, b.id AS b, crm_finance_guard.bank_rows_overlap(sa."accountNumber",a,sb."accountNumber",b) AS overlap
    FROM "BankTransaction" a CROSS JOIN "BankTransaction" b
    JOIN "BankStatement" sb ON sb.id=b."statementId" JOIN "BankStatement" sa ON sa.id=a."statementId"`
  assert.equal(comparisons.length, expected.size)
  for (const comparison of comparisons) assert.equal(comparison.overlap, expected.get(comparison.a + ':' + comparison.b))
  console.log(`SEC01 bank identity parity PASS: ${rows.length} identities, ${comparisons.length} overlap comparisons`)
}
main().catch(error => {
  console.error('SEC01 bank identity parity failed:', error instanceof Error ? error.name : 'unknown')
  process.exitCode = 1
}).finally(() => db.$disconnect())
