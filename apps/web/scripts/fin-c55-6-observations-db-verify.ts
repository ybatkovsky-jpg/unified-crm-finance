/** FIN-C.5.5.6.1 observations: OBS-01 designer-bonus sign-hook stability, OBS-02 pre-113 hash replay, OBS-04 supplier datetime replay. */
import { createHash, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { financeCredits } from '@/lib/db/finance-credits'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval, requestSupplierAdvanceApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C556_OBS_RUN_ID || `c556obs-${Date.now()}`
const now = new Date()
const day = (offsetDays: number) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offsetDays)).toISOString().slice(0, 10)
const TODAY = day(0), YESTERDAY = day(-1)
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const actor = { id: adminId, email: `${adminId}@invalid`, name: 'C556 observer', roleCodes: ['admin'] as const, isActive: true } as any
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C556_OBS_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
async function withPostedCommandGuardDisabled<T>(fn: () => Promise<T>): Promise<T> {
  // Test-only: simulate a historical PRE-migration row whose stored requestHash is the legacy format.
  await root.$executeRawUnsafe(`ALTER TABLE "FinancialCommand" DISABLE TRIGGER "finance_b1_command_guard"`)
  try { return await fn() } finally { await root.$executeRawUnsafe(`ALTER TABLE "FinancialCommand" ENABLE TRIGGER "finance_b1_command_guard"`) }
}
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-key` }

async function mkProject(tag: string, contract: string) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C556 ${tag}`, bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C556-${id}`.slice(0, 120), contactId, title: id, amount: contract, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C556-${id}`, name: id, contractId, contactId, contractAmount: contract, managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: contract, receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return { id, stageId, contactId }
}
async function receipt(stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`rcpt-${tag}`), description: `C556 receipt ${tag}` }, adminId)
}

async function main() {
  console.log(`FIN_C556_OBS START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C556 ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C556 ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C556 income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C556 expense', type: 'expense', isActive: true, updatedAt: now } })

  // OBS-02 — a client refund command posted before migration113 (legacy template requestHash) must replay successfully.
  {
    const p = await mkProject('obs02', '100000.00')
    await receipt(p.stageId, 120000, 'obs02') // credit 20000
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    const desc = 'OBS02 legacy template hash replay'
    const req = await requestClientRefundApproval({ creditId: credit.id, amount: 5000, description: desc }, adminId)
    await decideFinancialApproval(req.id, 'approved', dirId)
    const k = key('obs02')
    const res = await financeCredits.refundClientCredit(credit.id, { amount: 5000, idempotencyKey: k, approvalId: req.id, description: desc }, adminId)
    assert(res.replay === false && res.creditRemainingKopecks === '1500000', 'OBS-02 fixture v1 refund posted (remaining15000)')
    const commandKey = `client-refund:${credit.id}:${k}`
    const legacyHash = `client-refund:${credit.id}:${500000}:${desc}:${req.id}`
    const cmd0 = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: commandKey } })
    assert(cmd0.requestHash !== legacyHash && /^[a-f0-9]{64}$/.test(cmd0.requestHash), 'OBS-02 fixture current canonical sha256 hash differs from legacy template')
    await withPostedCommandGuardDisabled(() => root.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { requestHash: legacyHash } }))
    const count0 = { tx: await root.transaction.count({ where: { projectId: p.id } }), mv: await root.financeCreditMovement.count({ where: { creditId: credit.id } }) }
    const replay = await financeCredits.refundClientCredit(credit.id, { amount: 5000, idempotencyKey: k, approvalId: req.id, description: desc }, adminId)
    assert(replay.replay === true && replay.transactionId === res.transactionId && replay.movementId === res.movementId && replay.creditRemainingKopecks === '1500000', 'OBS-02 legacy pre-113 hash replay returns same ids and no new rows')
    const replayUnified = await financeCredits.refundClientAdvance({ amount: 5000, creditId: credit.id, idempotencyKey: k, approvalId: req.id, description: desc }, adminId) as any
    assert(replayUnified.replay === true && replayUnified.transactionId === res.transactionId && replayUnified.movementId === res.movementId, 'OBS-02 legacy hash replay also works through unified refundClientAdvance v1 delegation')
    assert(await root.transaction.count({ where: { projectId: p.id } }) === count0.tx && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === count0.mv, 'OBS-02 replays created no transaction/movement')
    const changed = await caught(() => financeCredits.refundClientCredit(credit.id, { amount: 4000, idempotencyKey: k, approvalId: req.id, description: desc }, adminId))
    assert(changed.length > 0 && await root.transaction.count({ where: { projectId: p.id } }) === count0.tx, 'OBS-02 changed amount under legacy hash still conflicts; no rows')
    console.log('C556_OBS02_PRE113_CLIENT_REFUND_LEGACY_TEMPLATE_HASH_REPLAY_COMPATIBLE_PASS')
  }

  // OBS-04 — supplier refund posted before migration115 may be replayed using the original datetime string.
  {
    const supId = `${RUN}-obs04-supplier`
    await root.counterparty.create({ data: { id: supId, name: 'C556 supplier', type: 'supplier', updatedAt: now } })
    const p = await mkProject('obs04', '100000.00')
    const sa = await requestSupplierAdvanceApproval({ projectId: p.id, counterpartyId: supId, amount: 50000, description: 'OBS04 supplier advance' }, adminId)
    await decideFinancialApproval(sa.id, 'approved', dirId)
    const adv = await financeSupplierCredits.createAdvance({ projectId: p.id, counterpartyId: supId, amount: 50000, idempotencyKey: key('obs04-adv'), approvalId: sa.id, description: 'OBS04 supplier advance' }, adminId)
    const creditId = adv.creditId
    const desc = 'OBS04 legacy datetime replay'
    const k = key('obs04-refund')
    const strictRes = await financeSupplierCredits.refundSupplierCredit(creditId, { amount: 5000, idempotencyKey: k, date: YESTERDAY, description: desc }, adminId)
    assert(strictRes.replay === false && strictRes.date === `${YESTERDAY}T00:00:00.000Z`, 'OBS-04 fixture supplier refund posted with strict calendar date; result date ISO midnight')
    const commandKey = `supplier-refund:${creditId}:${k}`
    const count0 = { tx: await root.transaction.count({ where: { projectId: p.id } }), mv: await root.financeCreditMovement.count({ where: { creditId } }) }
    const replayMidnight = await financeSupplierCredits.refundSupplierCredit(creditId, { amount: 5000, idempotencyKey: k, date: `${YESTERDAY}T00:00:00.000Z`, description: desc }, adminId)
    assert(replayMidnight.replay === true && replayMidnight.transactionId === strictRes.transactionId && replayMidnight.movementId === strictRes.movementId && replayMidnight.date === strictRes.date, 'OBS-04 original datetime midnight replay returns same ids/date')
    assert(await root.transaction.count({ where: { projectId: p.id } }) === count0.tx && await root.financeCreditMovement.count({ where: { creditId } }) === count0.mv, 'OBS-04 midnight replay created no new rows')
    // Simulate a pre-115 command whose datetime was not midnight: old requestHash embedded the exact datetime ISO.
    const nonMidnight = `${YESTERDAY}T10:30:00.000Z`
    const legacyHash = createHash('sha256').update(JSON.stringify({ commandType: 'SUPPLIER_REFUND', creditId, amountKopecks: 500000, date: new Date(nonMidnight).toISOString(), description: desc, projectId: null, counterpartyId: null })).digest('hex')
    await withPostedCommandGuardDisabled(() => root.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { requestHash: legacyHash } }))
    const replayNonMidnight = await financeSupplierCredits.refundSupplierCredit(creditId, { amount: 5000, idempotencyKey: k, date: nonMidnight, description: desc }, adminId)
    assert(replayNonMidnight.replay === true && replayNonMidnight.transactionId === strictRes.transactionId && replayNonMidnight.movementId === strictRes.movementId, 'OBS-04 non-midnight legacy datetime replay matches old exact-ISO requestHash and returns saved ids')
    // A NEW operation with a datetime string must still be rejected by the strict YYYY-MM-DD contract; no rows.
    const kNew = key('obs04-new-datetime')
    const beforeCmds = await root.financialCommand.count({ where: { projectId: p.id } })
    const errNew = await caught(() => financeSupplierCredits.refundSupplierCredit(creditId, { amount: 1000, idempotencyKey: kNew, date: nonMidnight, description: 'OBS04 new datetime must fail' }, adminId))
    assert(errNew.includes('ГГГГ-ММ-ДД') || errNew.includes('Некорректная дата'), `OBS-04 new datetime operation still rejected strict contract (${errNew.slice(0, 180)})`)
    assert(await root.financialCommand.count({ where: { projectId: p.id } }) === beforeCmds && await root.transaction.count({ where: { projectId: p.id } }) === count0.tx && await root.financeCreditMovement.count({ where: { creditId } }) === count0.mv, 'OBS-04 rejected new datetime created no command/transaction/movement')
    const errInvalid = await caught(() => financeSupplierCredits.refundSupplierCredit(creditId, { amount: 1000, idempotencyKey: key('obs04-invalid'), date: 'not-a-date', description: 'bad' }, adminId))
    assert(errInvalid.length > 0, 'OBS-04 invalid date string rejected')
    console.log('C556_OBS04_PRE115_SUPPLIER_REFUND_DATETIME_REPLAY_COMPATIBLE_STRICT_NEW_DATETIME_REJECTED_PASS')
  }

  // OBS-01 — acceptanceActs.sign -> outbox -> tryEarnDesignerBonusInTx immediate auto-earn stability across repeated fresh projects.
  {
    const ITER = 25
    for (let i = 1; i <= ITER; i++) {
      const p = await mkProject(`obs01-${i}`, '50000.00')
      await receipt(p.stageId, 50000, `obs01-${i}`)
      const act = await acceptanceActs.create(p.id, {}, actor)
      const ob = await financeRecognition.createObligation(p.id, { code: `OB-OBS01-${RUN}-${i}`.slice(0, 100), amountKopecks: '5000000' }, actor)
      await financeRecognition.createAllocation(p.id, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '5000000' }, actor)
      const bonusId = `${p.id}-bonus`
      await root.designerBonus.create({ data: { id: bonusId, projectId: p.id, designerId: actor.id, percent: 0.1, amount: '5000.00', status: 'pending', updatedAt: now } })
      const beforeCosts = await root.costEvent.count({ where: { projectId: p.id, sourceType: 'DESIGNER_BONUS_EARNED' } })
      assert(beforeCosts === 0, `OBS-01 iteration ${i}: no bonus cost before sign`)
      await acceptanceActs.sign(act.data.id, {}, actor)
      const costs = await root.costEvent.findMany({ where: { projectId: p.id, sourceType: 'DESIGNER_BONUS_EARNED' } })
      const q = await root.designerBonusQualification.findUnique({ where: { bonusId } })
      const items = await root.financeOutbox.findMany({ where: { payload: { path: ['projectId'], equals: p.id } }, select: { status: true, attempts: true, lastError: true } })
      assert(costs.length === 1 && costs[0].amountKopecks === 500_000n && !!q && q.confirmedPaymentKopecks === 5_000_000n, `OBS-01 iteration ${i}: sign hook immediately posts exactly one COGS5000 cost + qualification (costs=${costs.length})`)
      assert(items.length >= 1 && items.every(x => x.status === 'PROCESSED' && x.lastError === null), `OBS-01 iteration ${i}: all sign-hook outbox items processed synchronously with no error (${JSON.stringify(items)})`)
    }
    assert(await root.financeOutbox.count({ where: { topic: 'DESIGNER_BONUS_RECONCILE', status: 'PENDING' } }) === 0, 'OBS-01: no PENDING DESIGNER_BONUS_RECONCILE items after repeated sign hooks')
    console.log(`C556_OBS01_DESIGNER_BONUS_SIGN_HOOK_IMMEDIATE_AUTO_EARN_STABILITY_${ITER}_OF_${ITER}_PASS`)
  }

  console.log('FIN_C556_OBS PASS (OBS-01 stability25, OBS-02 legacy template hash, OBS-04 legacy datetime; OBS-03 separate upgrade test)')
}
main().catch(e => { console.error('FIN_C556_OBS FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
