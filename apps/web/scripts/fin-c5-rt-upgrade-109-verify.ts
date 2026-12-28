/** FIN-C.5.4 RT12: filled DB108 upgraded to109 without data loss (disposable PostgreSQL only). */
import { PrismaClient } from '@prisma/client'
import { readFileSync, writeFileSync } from 'node:fs'

const root = new PrismaClient()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C54_RT12_ASSERT: ${m}`) }

async function snapshot() {
  const m = await root.$queryRaw<Array<{ total: number; finished: number; rolledback: number }>>`
    SELECT count(*)::int AS total,
           count(*) FILTER (WHERE "finished_at" IS NOT NULL)::int AS finished,
           count(*) FILTER (WHERE "rolled_back_at" IS NOT NULL)::int AS rolledback
    FROM "_prisma_migrations"`
  const revenue = await root.revenueRecognition.aggregate({ _sum: { amountKopecks: true } })
  return {
    migrations: m[0],
    transactions: await root.transaction.count(),
    projectPayments: await root.projectPayment.count(),
    revenueKopecks: Number(revenue._sum.amountKopecks ?? 0n),
    cashFlowPayments: await root.cashFlowPayment.count(),
    invoices: await root.invoice.count(),
    financeCredits: await root.financeCredit.count(),
    financeCreditMovements: await root.financeCreditMovement.count(),
  }
}

async function main() {
  const phase = process.env.C54_UPGRADE_PHASE || 'after'
  const s = await snapshot()
  console.log(`C54_RT12_SNAPSHOT phase=${phase} ${JSON.stringify(s)}`)
  if (phase === 'before') {
    assert(s.migrations.total === 108 && s.migrations.finished === 108 && s.migrations.rolledback === 0, `pre-upgrade migrations are108 finished (got ${JSON.stringify(s.migrations)})`)
    assert(s.transactions === 4 && s.projectPayments === 4 && s.revenueKopecks === 500_000, `filled DB108 fixture expected transactions=4 projectPayments=4 revenueKopecks=500000 (got ${s.transactions}/${s.projectPayments}/${s.revenueKopecks})`)
    const out = process.env.C54_UPGRADE_SNAPSHOT_OUT
    assert(!!out, 'C54_UPGRADE_SNAPSHOT_OUT is required for the before phase')
    writeFileSync(out, JSON.stringify(s, null, 2) + '\n', 'utf8')
    console.log('C54_RT12_PRE109_FILLED_DB_SNAPSHOT_PASS migrations=108 filledTransactions=4 filledProjectPayments=4 revenueKopecks=500000')
    return
  }
  const file = process.env.C54_UPGRADE_BASELINE
  assert(!!file, 'C54_UPGRADE_BASELINE is required for the after phase')
  const before = JSON.parse(readFileSync(file, 'utf8')) as Awaited<ReturnType<typeof snapshot>>
  assert(s.migrations.total === 109 && s.migrations.finished === 109 && s.migrations.rolledback === 0, `post-upgrade migrations are109 all finished (got ${JSON.stringify(s.migrations)})`)
  const keys = ['transactions', 'projectPayments', 'revenueKopecks', 'cashFlowPayments', 'invoices', 'financeCredits', 'financeCreditMovements'] as const
  for (const k of keys) assert(s[k] === before[k], `post-upgrade data preserved for ${k} (${before[k]} -> ${s[k]})`)
  assert(s.financeCredits === 0 && s.financeCreditMovements === 0, 'upgrade does not fabricate credits/movements')
  console.log(`C54_RT12_UPGRADE_108_TO_109_DATA_PRESERVED_PASS migrations=${s.migrations.total} finished=${s.migrations.finished} rolledBack=${s.migrations.rolledback} transactions=${s.transactions} projectPayments=${s.projectPayments} revenueKopecks=${s.revenueKopecks} cashFlowPayments=${s.cashFlowPayments} invoices=${s.invoices} financeCreditsBefore=${before.financeCredits} financeCreditsAfter=${s.financeCredits}`)
}

main().catch(e => { console.error('C54_RT12 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} })
