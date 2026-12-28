/** FIN-C.5.5.5C-D matrices E01–E07/G03/G07/H04–H06/E05 + replay deleted project (controlled DB tests). */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { financeCredits } from '@/lib/db/finance-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55CD_RUN_ID || `c55cd-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55CD_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }

async function mkProject(tag: string, contract: string, stages?: Array<{ id: string; amount: string }>) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55CD ${tag}`, bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55CD-${id}`.slice(0, 120), contactId, title: id, amount: contract, status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55CD-${id}`, name: id, contractId, contactId, contractAmount: contract, managerId: adminId, updatedAt: now } })
  const st = stages ?? [{ id: `${id}-stage`, amount: contract }]
  for (const s of st) await root.projectPayment.create({ data: { id: s.id, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: s.amount, receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return { id, contactId, contractId, stageId: st[0].id, stageIds: st.map(s => s.id) }
}
async function receipt(stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`rcpt-${tag}`), description: `C55CD receipt ${tag}` }, adminId)
}
async function approvePlan(input: { projectId: string; amount: number; creditId?: string; creditRefund?: number; releases?: Array<{ stageId: string; amountKopecks: number }>; directRefunds?: Array<{ stageId: string; amountKopecks: number }>; description?: string }) {
  const req = await requestClientRefundApproval({ ...input, description: input.description ?? 'C55CD matrices' }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return req
}
async function advance(input: { amount: number; idempotencyKey: string; approvalId: string; creditId?: string; creditRefund?: number; releases?: Array<{ stageId: string; amountKopecks: number }>; directRefunds?: Array<{ stageId: string; amountKopecks: number }>; description?: string }) {
  return financeCredits.refundClientAdvance({ ...input, description: input.description ?? 'C55CD matrices' }, adminId)
}
async function netOf(stageId: string): Promise<bigint> {
  const r = await root.$queryRawUnsafe<Array<{ net: bigint }>>(`SELECT COALESCE(SUM(CASE WHEN kind='RELEASE' THEN -"amountKopecks" ELSE "amountKopecks" END),0)::bigint AS net FROM "FinanceCreditMovement" WHERE "targetPaymentId"=$1 AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE')`, stageId)
  return BigInt(r[0]?.net ?? 0n)
}

async function main() {
  console.log(`FIN_C55CD START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55CD ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55CD ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55CD income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-cat`, name: 'C55CD expense', type: 'expense', isActive: true, updatedAt: now } })

  // E01/E07 — partial release: netApplied 30000→20000, credit closed, OFFSET history intact; readers net; recordPayment uses net remainder.
  {
    const p = await mkProject('e01', '150000.00', [{ id: `${RUN}-e01-s1`, amount: '100000.00' }, { id: `${RUN}-e01-s2`, amount: '50000.00' }])
    const [s1, s2] = p.stageIds
    await receipt(s1, 130000, 'e01')
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 30000, idempotencyKey: key('e01-offset') }, adminId)
    const posBefore = await receivablePositions.getProjectPosition(p.id), covBefore = await projectPayments.getCoverage(p.id)
    assert(!!posBefore && covBefore.received === 130000 && posBefore.contractRemainderKopecks === '2000000' && posBefore.receivableKopecks === '0' && posBefore.schedule.find(x => x.id === s2)?.outstandingKopecks === '2000000', 'E01 before: coverage130000, remainder20000, s2 outstanding20000, recognized receivable0')
    const req = await approvePlan({ projectId: p.id, amount: 10000, creditId: credit.id, creditRefund: 10000, releases: [{ stageId: s2, amountKopecks: 1_000_000 }], description: 'E01 partial release' })
    await advance({ amount: 10000, creditId: credit.id, creditRefund: 10000, releases: [{ stageId: s2, amountKopecks: 1_000_000 }], idempotencyKey: key('e01-release'), approvalId: req.id, description: 'E01 partial release' })
    const mv = await root.financeCreditMovement.findMany({ where: { creditId: credit.id }, orderBy: [{ createdAt: 'asc' }] })
    const cr = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })
    const [row1, row2] = await Promise.all([root.projectPayment.findUniqueOrThrow({ where: { id: s1 } }), root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })])
    const posAfter = await receivablePositions.getProjectPosition(p.id), covAfter = await projectPayments.getCoverage(p.id)
    assert(mv.some(m => m.kind === 'OFFSET' && m.amountKopecks === 3_000_000n && m.targetPaymentId === s2) && mv.some(m => m.kind === 'RELEASE' && m.amountKopecks === 1_000_000n && m.targetPaymentId === s2) && mv.some(m => m.kind === 'REFUND' && m.amountKopecks === 1_000_000n), 'E01/E03 ledger: original OFFSET history kept + RELEASE + REFUND in same credit')
    assert(cr.remainingKopecks === 0n && cr.status === 'CLOSED' && cr.originalKopecks === 3_000_000n, 'E01 credit remaining0 CLOSED (0+release10000−refund10000), original30000 preserved')
    assert(row2.receivedAmount.toString() === '0' && row2.status === 'partial' && row2.receivedAt === null && Number(await netOf(s2)) === 2_000_000 && row1.receivedAmount.toString() === '100000' && row1.status === 'paid', 'E01/E07 s2 received unchanged0, netApplied20000, status partial; s1 unchanged paid100000')
    assert(covAfter.received === 120000 && !!posAfter && posAfter.netClientReceiptsKopecks === '12000000' && posAfter.contractRemainderKopecks === '3000000' && posAfter.receivableKopecks === '0' && posAfter.recognizedRevenueKopecks === '0' && posAfter.schedule.find(x => x.id === s2)?.outstandingKopecks === '3000000', 'E01/E07 readers net: coverage120000, remainder30000(stock grows10000), s2 outstanding30000, recognized receivable/revenue0')
    // E07 recordPayment net remainder: planned50000 − received0 − netApplied20000 = 30000 exactly; old OFFSET-only math would have created overpayment credit.
    const creditsBefore = await root.financeCredit.count({ where: { projectId: p.id } })
    await receipt(s2, 30000, 'e01-remainder')
    const row2b = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } }), covAfter2 = await projectPayments.getCoverage(p.id)
    assert(row2b.receivedAmount.toString() === '30000' && row2b.status === 'paid' && await root.financeCredit.count({ where: { projectId: p.id } }) === creditsBefore && covAfter2.received === 150000 && covAfter2.fullyPaid === true, 'E07 recordPayment applies exactly net remainder30000 (no new overpayment credit); coverage150000 fully paid')
    const updErr = await caught(() => projectPayments.update(s2, { plannedAmount: 60000 }))
    const delErr = await caught(() => projectPayments.delete(s2))
    assert(updErr.length > 0 && delErr.length > 0, 'E07/D05 project-payments update financial fields and delete blocked by RELEASE/OFFSET/refund history')
    console.log('C55CD_E01_E07_PARTIAL_RELEASE_NET_READERS_OFFSET_HISTORY_RECORD_PAYMENT_REMAINDER_PASS')
  }

  // E02/E04 — release/refund plan validation negatives (no rows/approvals created).
  {
    const p = await mkProject('e02', '200000.00', [{ id: `${RUN}-e02-s1`, amount: '100000.00' }, { id: `${RUN}-e02-s2`, amount: '100000.00' }])
    const [s1, s2] = p.stageIds
    await receipt(s1, 150000, 'e02') // credit50000
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 5000, idempotencyKey: key('e02-offset') }, adminId) // remaining45000, net s2=5000
    const pOther = await mkProject('e02-other', '100000.00')
    const base = { projectId: p.id, amount: 60000, creditId: credit.id, creditRefund: 60000, description: 'E04 invalid release plan' }
    const attempts: Array<[string, any]> = [
      ['no-release-needed-15000', { ...base, releases: [] }],
      ['wrong-release-total-10000', { ...base, releases: [{ stageId: s2, amountKopecks: 10_000_000 }] }],
      ['release-15000-exceeds-net-5000', { ...base, releases: [{ stageId: s2, amountKopecks: 1_500_000 }] }],
      ['release-on-other-project', { ...base, releases: [{ stageId: pOther.stageId, amountKopecks: 1_500_000 }] }],
      ['release-with-zero-credit', { projectId: p.id, amount: 100, creditRefund: 0, releases: [{ stageId: s2, amountKopecks: 100 }], description: 'E02 zero credit release' }],
      ['creditRefund-without-creditId', { projectId: p.id, amount: 100, creditRefund: 100, description: 'E04 no credit' }],
    ]
    for (const [name, input] of attempts) {
      const err = await caught(() => requestClientRefundApproval(input, adminId))
      assert(err.length > 0, `E02/E04 invalid plan rejected: ${name}`)
    }
    assert(await root.approvalRequest.count({ where: { projectId: p.id } }) === 0 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === 0, 'E02/E04 invalid plans created no approval/refund rows')
    console.log('C55CD_E02_E04_RELEASE_EXCEEDS_NET_OR_WRONG_TOTAL_OR_SCOPE_OR_MISSING_RELEASE_REJECTED_PASS')
  }

  // G03 — mixed receipt550000: stage500000 + credit50000; refund50000 credit +30000 direct =80000.
  {
    const p = await mkProject('g03', '500000.00')
    await receipt(p.stageId, 550000, 'g03')
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    assert(credit.remainingKopecks === 5_000_000n, 'G03 fixture credit50000 remaining; stage received500000')
    const req = await approvePlan({ projectId: p.id, amount: 80000, creditId: credit.id, creditRefund: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 3_000_000 }], description: 'G03 mixed refund' })
    const res = await advance({ amount: 80000, creditId: credit.id, creditRefund: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 3_000_000 }], idempotencyKey: key('g03-refund'), approvalId: req.id, description: 'G03 mixed refund' })
    const cr = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } }), pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })
    const pos = await receivablePositions.getProjectPosition(p.id)
    assert(res.releaseMovementIds.length === 0 && res.refundMovementId !== null && res.directRefundIds.length === 1, 'G03 mixed result: one REFUND movement + one direct allocation, no release (credit enough)')
    assert(cr.remainingKopecks === 0n && cr.status === 'CLOSED' && pp.receivedAmount.toString() === '470000' && pp.status === 'partial' && Number(await netOf(p.stageId)) === 0, 'G03 credit closed; stage received500000→470000 partial; net applied0')
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { id: res.cashDocumentId } })
    assert(doc.kind === 'CLIENT_REFUND' && doc.amountKopecks === 8_000_000n && await root.financeCreditMovement.count({ where: { commandKey: doc.commandKey, kind: 'REFUND' } }) === 1 && await root.financeCreditMovement.count({ where: { commandKey: doc.commandKey, kind: 'RELEASE' } }) === 0 && await root.projectPaymentRefund.count({ where: { cashDocumentId: doc.id } }) === 1, 'G03 doc800000 = REFUND500000 + direct300000; no RELEASE')
    assert(!!pos && pos.grossClientReceiptsKopecks === '55000000' && pos.clientRefundsKopecks === '8000000' && pos.netClientReceiptsKopecks === '47000000' && pos.receivedKopecks === '47000000' && pos.contractRemainderKopecks === '3000000' && pos.recognizedRevenueKopecks === '0' && pos.receivableKopecks === '0' && pos.overpaymentKopecks === '0', 'G03 position gross550000/refunds80000/net470000/remainder30000, recognized0/overpayment0')
    console.log('C55CD_G03_MIXED_550000_CREDIT50000_REFUND50000_DIRECT30000_CLOSED_CREDIT_AND_NET470000_PASS')
  }

  // G07 — legacy manual receipt (no FinanceCashDocument) direct refund works; no backfill/fake doc; gross/net report correct.
  {
    const p = await mkProject('g07', '100000.00')
    const legacyId = `${RUN}-g07-legacy-tx`
    await root.transaction.create({ data: { id: legacyId, projectId: p.id, categoryId: `${RUN}-income-cat`, createdBy: adminId, date: now, amount: '100000.00', type: 'income', status: 'confirmed', source: 'manual', paymentType: 'advance', description: 'C55CD legacy receipt', updatedAt: now } })
    await root.projectPayment.update({ where: { id: p.stageId }, data: { receivedAmount: '100000.00', transactionId: legacyId, status: 'paid', receivedAt: now, updatedAt: now } })
    const posBefore = await receivablePositions.getProjectPosition(p.id)
    assert(!!posBefore && posBefore.grossClientReceiptsKopecks === '10000000' && posBefore.netClientReceiptsKopecks === '10000000' && posBefore.receivedKopecks === '10000000' && await root.financeCashDocument.count({ where: { projectId: p.id } }) === 0, 'G07 before: legacy manual receipt counts gross/net100000 without FinanceCashDocument')
    const req = await approvePlan({ projectId: p.id, amount: 30000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 3_000_000 }], description: 'G07 legacy direct refund' })
    await advance({ amount: 30000, directRefunds: [{ stageId: p.stageId, amountKopecks: 3_000_000 }], idempotencyKey: key('g07-refund'), approvalId: req.id, description: 'G07 legacy direct refund' })
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stageId } })
    const posAfter = await receivablePositions.getProjectPosition(p.id)
    assert(pp.receivedAmount.toString() === '70000' && pp.transactionId === legacyId, 'G07 receivedAmount100000→70000; original legacy transaction link kept')
    assert(await root.transaction.count({ where: { projectId: p.id, type: 'income' } }) === 1 && await root.financeCashDocument.count({ where: { projectId: p.id, kind: 'CLIENT_RECEIPT' } }) === 0 && await root.financeCashDocument.count({ where: { projectId: p.id, kind: 'CLIENT_REFUND' } }) === 1, 'G07 no backfill/fake receipt doc; only one new CLIENT_REFUND doc')
    assert(!!posAfter && posAfter.grossClientReceiptsKopecks === '10000000' && posAfter.clientRefundsKopecks === '3000000' && posAfter.netClientReceiptsKopecks === '7000000' && posAfter.receivedKopecks === '7000000' && posAfter.contractRemainderKopecks === '3000000' && posAfter.receivableKopecks === '0', 'G07 position gross100000/refunds30000/net70000/received70000/remainder30000 unchanged legacy classification')
    console.log('C55CD_G07_LEGACY_MANUAL_RECEIPT_DIRECT_REFUND_NO_BACKFILL_GROSS_NET_CORRECT_PASS')
  }

  // E05 — closed period full rollback (credit release + direct + stage update); reopen then same request executes; replay/changed.
  {
    const p = await mkProject('e05', '500000.00', [{ id: `${RUN}-e05-s1`, amount: '100000.00' }, { id: `${RUN}-e05-s2`, amount: '200000.00' }])
    const [s1, s2] = p.stageIds
    await receipt(s1, 150000, 'e05-a'); const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 30000, idempotencyKey: key('e05-offset') }, adminId)
    await receipt(s2, 50000, 'e05-b')
    const req = await requestClientRefundApproval({ projectId: p.id, amount: 100000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 3_000_000 }], directRefunds: [{ stageId: s2, amountKopecks: 5_000_000 }], description: 'E05 closed period refund' }, adminId)
    await decideFinancialApproval(req.id, 'approved', dirId)
    const periodKey = vladivostokBusinessPeriod(now).periodKey
    const closed = await periodCloses.close({ period: periodKey, note: 'C55CD E05 close' }, adminId)
    const snap = async () => ({
      tx: await root.transaction.count({ where: { projectId: p.id } }), docs: await root.financeCashDocument.count({ where: { projectId: p.id } }),
      moves: await root.financeCreditMovement.count({ where: { creditId: credit.id } }), allocations: await root.projectPaymentRefund.count({ where: { projectId: p.id } }),
      commands: await root.financialCommand.count({ where: { projectId: p.id } }),
    })
    const before = await snap()
    const k = key('e05-refund')
    const body = { amount: 100000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 3_000_000 }], directRefunds: [{ stageId: s2, amountKopecks: 5_000_000 }], idempotencyKey: k, approvalId: req.id, description: 'E05 closed period refund' }
    const errClosed = await caught(() => advance(body))
    assert(errClosed.length > 0, 'E05 closed period refund rejected')
    const afterFail = await snap(), crFail = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } }), ppFail = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } }), apFail = await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })
    assert(JSON.stringify(afterFail) === JSON.stringify(before) && crFail.remainingKopecks === 2_000_000n && ppFail.receivedAmount.toString() === '50000' && apFail.status === 'approved' && apFail.consumedAt === null, 'E05 closed period FULL ROLLBACK: no tx/doc/movements/allocation/command/stage/credit/approval consumption leaked')
    assert(await root.financialCommand.count({ where: { projectId: p.id, status: 'IN_PROGRESS' } }) === 0, 'E05 closed period: no IN_PROGRESS command after rollback')
    await periodCloses.reopen(closed.period.id, { reason: 'C55CD E05 reopen' }, adminId)
    const res = await advance(body)
    assert(res.replay === false && res.creditId === credit.id && res.creditRemainingKopecks === '0' && res.releaseMovementIds.length === 1 && res.directRefundIds.length === 1, 'E05 reopen: same previously failed request now executes fully (release+refund+direct)')
    const crOk = await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } }), ppOk = await root.projectPayment.findUniqueOrThrow({ where: { id: s2 } })
    assert(crOk.remainingKopecks === 0n && crOk.status === 'CLOSED' && ppOk.receivedAmount.toString() === '0' && ppOk.status === 'planned' && Number(await netOf(s2)) === 0, 'E05 after reopen: credit closed, s2 received0/net0 planned')
    const replay = await advance(body)
    assert(replay.replay === true && replay.transactionId === res.transactionId && replay.releaseMovementIds[0] === res.releaseMovementIds[0], 'E05 replay after reopen returns same ids')
    const changed = await caught(() => advance({ ...body, amount: 99000, directRefunds: [{ stageId: s2, amountKopecks: 4_900_000 }] }))
    assert(changed.length > 0, 'E05 replay changed payload same key conflicts')
    console.log('C55CD_E05_CLOSED_PERIOD_FULL_ROLLBACK_REOPEN_SAME_REQUEST_REPLAY_CHANGED_PASS')
  }

  // E06/H05 — direct DML invariants: balance growth no release, forged RELEASE wrong/missing command, wrong target, release>netApplied.
  {
    const p = await mkProject('e06', '200000.00', [{ id: `${RUN}-e06-s1`, amount: '100000.00' }, { id: `${RUN}-e06-s2`, amount: '100000.00' }])
    const [s1, s2] = p.stageIds
    await receipt(s1, 150000, 'e06') // credit50000
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 5000, idempotencyKey: key('e06-offset') }, adminId) // remaining45000, netApplied s2=5000
    const off = await root.financeCreditMovement.findFirstOrThrow({ where: { creditId: credit.id, kind: 'OFFSET' } })
    const errBalance = await caught(() => root.$transaction(async tx => { await tx.financeCredit.update({ where: { id: credit.id }, data: { remainingKopecks: 4_600_000n, status: 'PARTIAL', updatedAt: new Date() } }) }))
    assert(/FIN_CREDIT_BALANCE_MISMATCH/.test(errBalance), `E06 direct remaining increase without RELEASE rejected by commit balance guard (${errBalance.slice(0, 160)})`)
    assert((await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })).remainingKopecks === 4_500_000n, 'E06 failed balance update rolled back; remaining45000 kept')
    const period = vladivostokBusinessPeriod(now)
    const baseMv = { creditId: credit.id, kind: 'RELEASE' as const, targetType: 'PAYMENT_STAGE', targetPaymentId: s2, targetInvoiceId: null, businessDate: period.businessDate, periodKey: period.periodKey, createdBy: adminId }
    const mvCount0 = await root.financeCreditMovement.count({ where: { creditId: credit.id } })
    const errWrongCommand = await caught(() => root.$transaction(async tx => { await tx.financeCreditMovement.create({ data: { id: randomUUID(), ...baseMv, amountKopecks: 5_000n, commandKey: off.commandKey } }) }))
    assert(errWrongCommand.length > 0 && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === mvCount0, 'E06/H05 forged RELEASE under FINANCE_CREDIT_OFFSET command rejected; no movement left')
    const errNoCommand = await caught(() => root.$transaction(async tx => { await tx.financeCreditMovement.create({ data: { id: randomUUID(), ...baseMv, amountKopecks: 5_000n, commandKey: `${RUN}-no-such-command` } }) }))
    assert(errNoCommand.length > 0 && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === mvCount0, 'E06/H05 forged RELEASE without command rejected; no movement left')
    const errTarget = await caught(() => root.$transaction(async tx => { await tx.financeCreditMovement.create({ data: { id: randomUUID(), ...baseMv, amountKopecks: 1_000n, targetType: 'INVOICE', targetPaymentId: null, targetInvoiceId: `${RUN}-missing-invoice`, commandKey: off.commandKey } }) }))
    assert(errTarget.length > 0 && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === mvCount0, 'E06/H05 forged RELEASE with INVOICE target rejected by guard/check')
    const errOverNet = await caught(() => root.$transaction(async tx => { await tx.financeCreditMovement.create({ data: { id: randomUUID(), ...baseMv, amountKopecks: 600_000n, commandKey: off.commandKey } }) }))
    assert(errOverNet.length > 0 && await root.financeCreditMovement.count({ where: { creditId: credit.id } }) === mvCount0, 'E06/H05 RELEASE amount6000 > netApplied5000 rejected')
    console.log('C55CD_E06_H05_DIRECT_BALANCE_GROWTH_FORGED_RELEASE_WRONG_COMMAND_TARGET_OVERN_ET_REJECTED_PASS')
  }

  // H04 — allowed two RELEASE on different stages + one REFUND; duplicate release/stage and second REFUND rejected; allocation immutability H06.
  let multiDoc: any = null
  {
    const p = await mkProject('h04', '300000.00', [{ id: `${RUN}-h04-s1`, amount: '100000.00' }, { id: `${RUN}-h04-s2`, amount: '100000.00' }, { id: `${RUN}-h04-s3`, amount: '100000.00' }])
    const [s1, s2, s3] = p.stageIds
    await receipt(s1, 150000, 'h04') // s1 received100000, credit50000
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p.id, kind: 'CLIENT_OVERPAYMENT' } })
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s2, amount: 20000, idempotencyKey: key('h04-o2') }, adminId)
    await financeCredits.offsetClientCreditToStage(credit.id, { stageId: s3, amount: 15000, idempotencyKey: key('h04-o3') }, adminId) // remaining15000, net s2=20000 s3=15000
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 2_000_000 }, { stageId: s3, amountKopecks: 1_500_000 }], description: 'H04 two releases allowed' })
    const res = await advance({ amount: 50000, creditId: credit.id, creditRefund: 50000, releases: [{ stageId: s2, amountKopecks: 2_000_000 }, { stageId: s3, amountKopecks: 1_500_000 }], idempotencyKey: key('h04-refund'), approvalId: req.id, description: 'H04 two releases allowed' })
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { id: res.cashDocumentId } }); multiDoc = doc
    const movements = await root.financeCreditMovement.findMany({ where: { commandKey: doc.commandKey } })
    assert(res.releaseMovementIds.length === 2 && res.refundMovementId !== null && movements.filter(m => m.kind === 'RELEASE').length === 2 && movements.filter(m => m.kind === 'REFUND').length === 1 && movements.filter(m => m.kind === 'REFUND')[0].amountKopecks === 5_000_000n, 'H04/D02: one CLIENT_REFUND command with TWO RELEASE rows (different stages) + ONE REFUND allowed')
    const [c2, c3] = await Promise.all([netOf(s2), netOf(s3)])
    assert(c2 === 0n && c3 === 0n && (await root.financeCredit.findUniqueOrThrow({ where: { id: credit.id } })).remainingKopecks === 0n, 'H04: both released stages net0 and credit CLOSED')
    const mvCount = movements.length
    const errDup = await caught(() => root.$transaction(async tx => {
      const src = movements.find(m => m.kind === 'RELEASE')!
      await tx.financeCreditMovement.create({ data: { id: randomUUID(), creditId: src.creditId, kind: 'RELEASE', amountKopecks: src.amountKopecks, targetType: src.targetType, targetPaymentId: src.targetPaymentId, businessDate: src.businessDate, periodKey: src.periodKey, commandKey: src.commandKey, createdBy: src.createdBy } })
    }))
    assert(errDup.length > 0, 'H04 duplicate RELEASE on same stage/command rejected')
    const errSecondRefund = await caught(() => root.$transaction(async tx => {
      await tx.financeCreditMovement.create({ data: { id: randomUUID(), creditId: credit.id, kind: 'REFUND', amountKopecks: 1n, cashDocumentId: doc.id, businessDate: doc.businessDate, periodKey: doc.periodKey, commandKey: doc.commandKey, createdBy: doc.createdBy } })
    }))
    assert(errSecondRefund.length > 0, 'H04 second REFUND movement in same command rejected')
    assert(await root.financeCreditMovement.count({ where: { commandKey: doc.commandKey } }) === mvCount, 'H04 duplicate attempts rolled back, original two RELEASE+REFUND preserved')
    console.log('C55CD_H04_TWO_RELEASES_DIFFERENT_STAGES_PLUS_ONE_REFUND_ALLOWED_DUPLICATE_RELEASE_AND_SECOND_REFUND_REJECTED_PASS')
  }

  // H06 — allocation sum guard on forged extra direct allocation; append-only ProjectPaymentRefund update/delete immutable.
  {
    const p = await mkProject('h06', '200000.00', [{ id: `${RUN}-h06-a`, amount: '100000.00' }, { id: `${RUN}-h06-b`, amount: '100000.00' }])
    const [a, b] = p.stageIds
    await receipt(a, 100000, 'h06-a'); await receipt(b, 20000, 'h06-b')
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: a, amountKopecks: 5_000_000 }], description: 'H06 refund A' })
    const res = await advance({ amount: 50000, directRefunds: [{ stageId: a, amountKopecks: 5_000_000 }], idempotencyKey: key('h06-refund'), approvalId: req.id, description: 'H06 refund A' })
    const doc = await root.financeCashDocument.findUniqueOrThrow({ where: { id: res.cashDocumentId } })
    const allocId = res.directRefundIds[0]
    const immUpdate = await caught(() => root.projectPaymentRefund.update({ where: { id: allocId }, data: { amountKopecks: 1n } }))
    const immDelete = await caught(() => root.projectPaymentRefund.delete({ where: { id: allocId } }))
    assert(/FIN_PAYMENT_REFUND_IMMUTABLE/.test(immUpdate) && /FIN_PAYMENT_REFUND_IMMUTABLE/.test(immDelete), 'H06 ProjectPaymentRefund UPDATE and DELETE rejected by immutable trigger')
    const errAlloc = await caught(() => root.$transaction(async tx => {
      await tx.projectPaymentRefund.create({ data: { id: randomUUID(), cashDocumentId: doc.id, targetPaymentId: b, projectId: p.id, amountKopecks: 1_000_000n, businessDate: doc.businessDate, periodKey: doc.periodKey, commandKey: doc.commandKey, createdBy: doc.createdBy } })
      await tx.projectPayment.update({ where: { id: b }, data: { receivedAmount: '10000.00', updatedAt: new Date() } })
    }))
    assert(/FIN_CLIENT_REFUND_ALLOCATION_MISMATCH/.test(errAlloc), `H06 forged extra ProjectPaymentRefund10000 beyond doc amount50000 rejected by deferred allocation sum guard (${errAlloc.slice(0, 200)})`)
    const bRow = await root.projectPayment.findUniqueOrThrow({ where: { id: b } })
    assert(bRow.receivedAmount.toString() === '20000' && await root.projectPaymentRefund.count({ where: { cashDocumentId: doc.id } }) === 1, 'H06 malicious allocation/received update rolled back; b remains20000 and one allocation for doc')
    console.log('C55CD_H06_ALLOCATION_SUM_GUARD_AND_PROJECTPAYMENTREFUND_IMMUTABLE_PASS')
  }

  // Replay after project deleted: even canViewAllProjects users must not get a successful replay bypassing current project scope (v2 + v1).
  {
    const p = await mkProject('replay-del-v2', '100000.00')
    await receipt(p.stageId, 100000, 'replay-del-v2')
    const req = await approvePlan({ projectId: p.id, amount: 50000, creditRefund: 0, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], description: 'replay deleted v2' })
    const k = key('replay-del-v2'); const body = { amount: 50000, directRefunds: [{ stageId: p.stageId, amountKopecks: 5_000_000 }], idempotencyKey: k, approvalId: req.id, description: 'replay deleted v2' }
    await advance(body)
    const before = await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } })
    await root.$executeRawUnsafe(`ALTER TABLE "Project" DISABLE TRIGGER "project_financial_retention"`)
    try { await root.project.update({ where: { id: p.id }, data: { deletedAt: new Date() } }) } finally { await root.$executeRawUnsafe(`ALTER TABLE "Project" ENABLE TRIGGER "project_financial_retention"`) }
    const errDeleted = await caught(() => advance(body))
    assert(errDeleted.length > 0 && /Проект вне области доступа|Проект не найден/.test(errDeleted), `Replay deleted v2 project denied for canViewAllProjects user (${errDeleted.slice(0, 200)})`)
    assert(await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === before, 'Replay deleted v2 project: no new rows')

    const p1 = await mkProject('replay-del-v1', '100000.00')
    await receipt(p1.stageId, 120000, 'replay-del-v1')
    const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: p1.id, kind: 'CLIENT_OVERPAYMENT' } })
    const req1 = await requestClientRefundApproval({ creditId: credit.id, amount: 5000, description: 'replay deleted v1' }, adminId); await decideFinancialApproval(req1.id, 'approved', dirId)
    const k1 = key('replay-del-v1'); await financeCredits.refundClientCredit(credit.id, { amount: 5000, idempotencyKey: k1, approvalId: req1.id, description: 'replay deleted v1' }, adminId)
    const before1 = await root.transaction.count({ where: { projectId: p1.id, source: 'client_refund' } })
    await root.$executeRawUnsafe(`ALTER TABLE "Project" DISABLE TRIGGER "project_financial_retention"`)
    try { await root.project.update({ where: { id: p1.id }, data: { deletedAt: new Date() } }) } finally { await root.$executeRawUnsafe(`ALTER TABLE "Project" ENABLE TRIGGER "project_financial_retention"`) }
    const errDeleted1 = await caught(() => financeCredits.refundClientCredit(credit.id, { amount: 5000, idempotencyKey: k1, approvalId: req1.id, description: 'replay deleted v1' }, adminId))
    assert(errDeleted1.length > 0 && /Проект вне области доступа|Проект не найден/.test(errDeleted1), `Replay deleted v1 project denied for canViewAllProjects user (${errDeleted1.slice(0, 200)})`)
    assert(await root.transaction.count({ where: { projectId: p1.id, source: 'client_refund' } }) === before1, 'Replay deleted v1 project: no new rows')
    console.log('C55CD_REPLAY_DELETED_PROJECT_V2_AND_V1_DENIED_EVEN_CANVIEWALLPROJECTS_PASS')
  }

  // E03 is covered by BRT07 (full release opens stage, credit closes, history kept).
  console.log('FIN_C55CD PASS (E01 E02 E04 E05 E06 E07 G03 G07 H04 H05 H06 + replay deleted project; E03=BRT07)')
}
main().catch(e => { console.error('FIN_C55CD FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
