/**
 * FIN-R01 revenue recognition integration verification on real disposable PostgreSQL.
 * Run from apps/web with DATABASE_URL pointing to a disposable DB:
 *   R01_RUN_ID=r01local npx tsx scripts/fin-r01-revenue-recognition-db-verify.ts
 */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { hasFullAcceptanceCoverage } from '@/lib/db/acceptance-coverage'
import { periodCloses } from '@/lib/db/period-closes'
import { projects } from '@/lib/db/projects'
import { disconnectPrisma } from '@/lib/db/prisma'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'

const root = new PrismaClient()
const RUN = process.env.R01_RUN_ID || `r01-${Date.now()}`
const now = new Date()
let pass = 0, fail = 0; const failures: string[] = []; let keySeq = 0
const actor: any = { id: `${RUN}-admin`, email: `${RUN}-admin@example.invalid`, name: 'R01 Admin', roleCodes: ['admin'], isActive: true }
const contactId = `${RUN}-contact`
const ikey = (tag: string) => `${RUN}-${tag}-${String(++keySeq).padStart(4, '0')}-idem-key`
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error('ASSERT: ' + m) }
function et(e: any) { return `${e?.code || ''} ${e?.message || e}`.replace(/\s+/g, ' ').slice(0, 800) }
function ok(label: string, detail = '') { pass++; console.log(`R01_PASS ${label}${detail ? ' :: ' + detail : ''}`) }
function bad(label: string, detail: string) { fail++; failures.push(label + ' :: ' + detail); console.log(`R01_FAIL ${label} :: ${detail}`) }
async function check(label: string, fn: () => Promise<string | void>) { try { const d = await fn(); ok(label, d || '') } catch (e) { bad(label, et(e)) } }
async function expectReject(label: string, fn: () => Promise<unknown>, tokens: string[]) {
  try { await fn(); bad(label, 'EXPECTED_REJECTION_NOT_RAISED') }
  catch (e) { const t = et(e); if (tokens.some(x => t.includes(x))) ok(label, t); else bad(label, t) }
}
async function makeProject(id: string, amount = '100000.00') {
  const contractId = `${id}-contract`
  await root.contract.create({ data: { id: contractId, number: `NUM-${id}`, contactId, title: `R01 ${id}`, amount, currency: 'RUB', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `EXT-${id}`, name: `R01 ${id}`, contractId, contactId, contractAmount: amount, currency: 'RUB', managerId: actor.id, status: 'lead', updatedAt: now } })
  return contractId
}
async function revenueRows(projectId: string) { return root.revenueRecognition.findMany({ where: { projectId }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }) }
async function commands(projectId: string) { return root.financialCommand.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } }) }

async function main() {
  console.log(`R01_DB_VERIFY START run=${RUN} now=${now.toISOString()}`)
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: RUN + '-admin-role', code: 'admin', name: 'Test admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: RUN + '-admin-role' } })
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'R01 Customer', updatedAt: now } })

  const p1 = `${RUN}-main`
  let obligationId = '', act1 = '', act2 = '', originalAct2 = ''
  await check('R01-01 obligations exact kopecks + cumulative contract cap + list', async () => {
    const pCap = `${RUN}-cap`
    const contractId = await makeProject(pCap)
    const o1 = await financeRecognition.createObligation(pCap, { code: 'OB-R01-1', title: 'Работы', amountKopecks: '4000000' }, actor)
    const o2 = await financeRecognition.createObligation(pCap, { code: 'OB-R01-2', amountKopecks: 6000000 }, actor)
    assert(o1.amountKopecks === '4000000' && o1.contractId === contractId && o1.currency === 'RUB', 'first serialized obligation')
    assert(o2.amountKopecks === '6000000', 'second serialized obligation')
    await expectReject('R01-01 reject obligation sum above contract', () => financeRecognition.createObligation(pCap, { code: 'OB-R01-OVER', amountKopecks: 1 }, actor), ['превышает стоимость договора'])
    const list = await financeRecognition.listObligations(pCap)
    assert(list.length === 2 && list.map(o => o.code).join(',') === 'OB-R01-1,OB-R01-2', 'list two obligations')
    return `obligations=${list.length}; total=10000000 kopecks; over-contract rejected`
  })

  await check('R01-02 allocation creation / cap / duplicate / list', async () => {
    await makeProject(p1)
    const mainOb = await financeRecognition.createObligation(p1, { code: 'OB-MAIN-100', amountKopecks: '10000000' }, actor)
    obligationId = mainOb.id
    const a1 = await acceptanceActs.create(p1, {}, actor)
    const a2 = await acceptanceActs.createAdditional(p1, ikey('R01-ACTS'), {}, actor)
    act1 = a1.data.id; act2 = a2.data.id
    const al1 = await financeRecognition.createAllocation(p1, { acceptanceActId: act1, obligationId, amountKopecks: '4000000', scopeDescription: 'Этап 1' }, actor)
    assert(al1.amountKopecks === '4000000' && al1.recognizedKopecks === '0' && al1.acceptanceAct?.number === 1, 'allocation first serialized')
    await expectReject('R01-02 duplicate act/obligation allocation rejected', () => financeRecognition.createAllocation(p1, { acceptanceActId: act1, obligationId, amountKopecks: 1 }, actor), ['уже распределено'])
    await expectReject('R01-02 request above remaining obligation capacity rejected', () => financeRecognition.createAllocation(p1, { acceptanceActId: act2, obligationId, amountKopecks: '7000000' }, actor), ['превышает договорное обязательство'])
    const al2 = await financeRecognition.createAllocation(p1, { acceptanceActId: act2, obligationId, amountKopecks: '6000000' }, actor)
    assert(al2.amountKopecks === '6000000', 'second allocation')
    const list = await financeRecognition.listAllocations(p1)
    assert(list.length === 2 && list.reduce((s, a) => s + BigInt(a.amountKopecks), 0n) === 10000000n, 'allocations total 10000000')
    return '40% + 60% allocation; over/duplicate rejected'
  })

  await check('R01-03 signing act1 atomically posts only act1 original revenue', async () => {
    const signed = await acceptanceActs.sign(act1, { signMethod: 'paper' }, actor)
    assert(signed.status === 'signed' && !!signed.signedAt && signed.signerType === 'legal', 'act1 signed')
    const rows = await revenueRows(p1)
    assert(rows.length === 1 && rows[0].acceptanceActId === act1 && rows[0].amountKopecks === 4000000n && rows[0].entryType === 'ORIGINAL', 'one act1 original revenue')
    assert(rows[0].businessDate.toISOString().slice(0, 10) === vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10), 'businessDate current Vladivostok date')
    assert(rows[0].periodKey === vladivostokBusinessPeriod(now).periodKey, 'periodKey matches date')
    assert((await root.revenueRecognition.count({ where: { acceptanceActId: act2 } })) === 0, 'act2 draft no revenue')
    assert((await acceptanceActs.findById(act2))?.status === 'draft', 'act2 remains draft')
    assert(await hasFullAcceptanceCoverage(root as any, p1) === false, 'coverage still false before act2')
    const cmds = await commands(p1)
    assert(cmds.length === 1 && cmds[0].commandType === 'RECOGNIZE_REVENUE' && cmds[0].status === 'POSTED' && cmds[0].resultId === rows[0].id, 'one POSTED recognition command')
    return `act1 revenue=4000000; act2=no revenue; command POSTED; coverage=false`
  })

  await check('R01-03b allocation to another obligation after act signing rejected', async () => {
    const p = `${RUN}-after-sign`; await makeProject(p)
    const a = await acceptanceActs.create(p, {}, actor)
    const o1 = await financeRecognition.createObligation(p, { code: 'OB-AFTER-1', amountKopecks: '5000000' }, actor)
    const o2 = await financeRecognition.createObligation(p, { code: 'OB-AFTER-2', amountKopecks: '5000000' }, actor)
    await financeRecognition.createAllocation(p, { acceptanceActId: a.data.id, obligationId: o1.id, amountKopecks: '5000000' }, actor)
    await acceptanceActs.sign(a.data.id, {}, actor)
    await expectReject('R01-03b second allocation after signing rejected', () => financeRecognition.createAllocation(p, { acceptanceActId: a.data.id, obligationId: o2.id, amountKopecks: '5000000' }, actor), ['до подписания акта'])
    return 'draft-only allocation guard remains after first allocation posted'
  })

  await check('R01-04 signing act2 posts 6000000 and makes full coverage true', async () => {
    const signed = await acceptanceActs.sign(act2, { signMethod: 'paper' }, actor)
    assert(signed.status === 'signed', 'act2 signed')
    const rows = await revenueRows(p1)
    assert(rows.length === 2 && rows[1].amountKopecks === 6000000n && rows[1].acceptanceActId === act2, 'act2 original6m')
    originalAct2 = rows[1].id
    assert(await hasFullAcceptanceCoverage(root as any, p1) === true, 'full coverage true')
    const rr = await projects.getClosureReadiness(p1); const c = rr.conditions.find(x => x.key === 'act_signed')
    assert(c?.met === true, 'closure readiness act condition true')
    const cmds = await commands(p1)
    assert(cmds.length === 2 && cmds.every(c => c.status === 'POSTED' && c.commandType === 'RECOGNIZE_REVENUE'), 'two posted commands')
    return 'revenue=4000000+6000000; coverage true; two POSTED commands'
  })

  await check('R01-05 reversal exact negative, replay idempotency, changed payload/duplicate reversal reject', async () => {
    const key = ikey('R01-REV')
    const r = await financeRecognition.reverseRevenue(originalAct2, key, { reasonCode: 'claim correction' }, actor)
    assert(r.replayed === false && r.data.entryType === 'REVERSAL' && r.data.amountKopecks === '-6000000' && r.data.reversalOfId === originalAct2 && r.data.reasonCode === 'claim correction', 'reversal row exact opposite')
    assert(r.data.recognitionGeneration === 1 && r.data.acceptanceActId === act2, 'same generation/act')
    const replay = await financeRecognition.reverseRevenue(originalAct2, key, { reasonCode: 'claim correction' }, actor)
    assert(replay.replayed === true && replay.data.id === r.data.id, 'replay same row')
    assert((await root.revenueRecognition.count({ where: { reversalOfId: originalAct2 } })) === 1, 'one reversal row')
    await expectReject('R01-05 same key changed payload rejected', () => financeRecognition.reverseRevenue(originalAct2, key, { reasonCode: 'different' }, actor), ['Ключ идемпотентности уже использован'])
    await expectReject('R01-05 new key same original rejected', () => financeRecognition.reverseRevenue(originalAct2, ikey('R01-REV2'), { reasonCode: 'again' }, actor), ['уже сторнировано'])
    await expectReject('R01-05 reversal of reversal rejected', () => financeRecognition.reverseRevenue(r.data.id, ikey('R01-REV3'), { reasonCode: 'rev-of-rev' }, actor), ['только оригинальное признание'])
    const rows = await revenueRows(p1)
    assert(rows.length === 3, 'three revenue rows (2 original + reversal)')
    assert(rows.reduce((s, x) => s + x.amountKopecks, 0n) === 4000000n, 'net recognized 4000000')
    assert(await hasFullAcceptanceCoverage(root as any, p1) === false, 'coverage false after reversal')
    const fetched = await financeRecognition.listRevenueRecognitions(p1)
    assert(fetched.length === 3 && fetched[2].amountKopecks === '-6000000', 'list DTO signed strings')
    return 'reversal=-6000000; net=4000000; replay same id; changed/duplicate rejected'
  })

  await check('R01-06 legacy sign without allocations creates no finance rows (compatibility)', async () => {
    const p = `${RUN}-legacy`; await makeProject(p)
    const a = await acceptanceActs.create(p, {}, actor)
    const signed = await acceptanceActs.sign(a.data.id, {}, actor)
    assert(signed.status === 'signed', 'legacy signed')
    assert((await root.revenueRecognition.count({ where: { projectId: p } })) === 0, 'no revenue rows without allocations')
    assert((await root.financialCommand.count({ where: { projectId: p } })) === 0, 'no finance command')
    assert(await hasFullAcceptanceCoverage(root as any, p) === true, 'legacy single signed act coverage compatibility true')
    return 'signed; zero finance rows; legacy coverage true'
  })

  await check('R01-07 closed period rejects signing and rolls back act/signature/ledger/command', async () => {
    const p = `${RUN}-closed-sign`; const contractId = await makeProject(p)
    const a = await acceptanceActs.create(p, {}, actor); const actId = a.data.id
    const ob = await financeRecognition.createObligation(p, { code: 'OB-CLOSED', amountKopecks: '10000000' }, actor)
    await financeRecognition.createAllocation(p, { acceptanceActId: actId, obligationId: ob.id, amountKopecks: '10000000' }, actor)
    const period = vladivostokBusinessPeriod(new Date()).periodKey
    const closed = await periodCloses.close({ period, note: 'r01 diagnostic closed period' }, actor.id)
    assert(closed.period.isClosed === true, 'period closed')
    await expectReject('R01-07 sign during closed period rejected', () => acceptanceActs.sign(actId, {}, actor), ['Финансовый период'])
    const after = await root.acceptanceAct.findUnique({ where: { id: actId } })
    assert(after?.status === 'draft' && after.signedAt === null && after.signedById === null, 'act update rolled back')
    assert((await root.revenueRecognition.count({ where: { acceptanceActId: actId } })) === 0, 'no revenue row after rollback')
    assert((await root.financialCommand.count({ where: { projectId: p } })) === 0, 'no command row after rollback')
    const opened = await periodCloses.reopen(closed.period.id, { reason: 'r01 diagnostic reopen' }, actor.id)
    assert(opened.isClosed === false, 'period reopened')
    const signed = await acceptanceActs.sign(actId, {}, actor)
    assert(signed.status === 'signed', 'sign after reopen')
    const rows = await revenueRows(p)
    assert(rows.length === 1 && rows[0].amountKopecks === 10000000n, 'revenue posted after reopen')
    return 'closed reject: act draft, revenue0, commands0; reopened sign posts10000000'
  })

  await expectReject('R01-08 closed period rejects reversal and leaves ledger unchanged', async () => {
    const p = `${RUN}-closed-sign`; const period = vladivostokBusinessPeriod(new Date()).periodKey
    const closed = await periodCloses.close({ period, note: 'r01 reversal close' }, actor.id)
    const orig = (await revenueRows(p))[0]
    try {
      await financeRecognition.reverseRevenue(orig.id, ikey('R01-CLOSED-REV'), { reasonCode: 'period test' }, actor)
    } finally {
      const row = await root.periodClose.findUnique({ where: { period } })
      if (row?.isClosed) await periodCloses.reopen(row.id, { reason: 'r01 test reopen' }, actor.id)
    }
  }, ['Финансовый период'])
  await check('R01-08 after closed-period reversal failure no reversal/command persisted', async () => {
    const p = `${RUN}-closed-sign`; const orig = (await revenueRows(p))[0]
    assert((await root.revenueRecognition.count({ where: { reversalOfId: orig.id } })) === 0, 'no reversal row')
    assert((await root.financialCommand.count({ where: { projectId: p } })) === 1, 'still only original recognition command')
    return 'no partial reversal or command persisted'
  })

  await check('R01-09 concurrent sign same act: one succeeds, one conflicts, single revenue/command', async () => {
    const p = `${RUN}-race-sign`; await makeProject(p)
    const a = await acceptanceActs.create(p, {}, actor); const actId = a.data.id
    const ob = await financeRecognition.createObligation(p, { code: 'OB-RACE-SIGN', amountKopecks: '10000000' }, actor)
    await financeRecognition.createAllocation(p, { acceptanceActId: actId, obligationId: ob.id, amountKopecks: '10000000' }, actor)
    const results = await Promise.all(Array.from({ length: 2 }, () => acceptanceActs.sign(actId, {}, actor).then(r => ({ ok: true, status: r.status })).catch(e => ({ ok: false, error: et(e) }))))
    const good = results.filter((r: any) => r.ok) as any[]; const bads = results.filter((r: any) => !r.ok) as any[]
    assert(good.length === 1 && good[0].status === 'signed', 'one sign succeeds: ' + JSON.stringify(results).slice(0, 300))
    assert(bads.length === 1 && /Подписанный акт нельзя изменить|409|Conflict/i.test(bads[0].error), 'other sign conflicts: ' + JSON.stringify(results).slice(0, 300))
    const rows = await revenueRows(p); assert(rows.length === 1 && rows[0].amountKopecks === 10000000n, 'single revenue row')
    const cmds = await commands(p); assert(cmds.length === 1 && cmds[0].status === 'POSTED', 'single posted command')
    return `one success one conflict; revenue rows1; POSTED commands1`
  })

  console.log(`R01_DB_VERIFY SUMMARY pass=${pass} fail=${fail}`)
  if (failures.length) { console.log('FAILURES:'); failures.forEach(f => console.log(' - ' + f)) }
  if (fail) process.exitCode = 1
}
main().catch(e => { console.error('R01_DB_VERIFY_FATAL', e?.stack || e); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
