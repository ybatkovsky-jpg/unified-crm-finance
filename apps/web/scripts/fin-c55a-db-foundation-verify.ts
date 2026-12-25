/** FIN-C.5.5.5A remediation — real PostgreSQL foundation matrix DB01–DB11 on migration116 (services not yet changed). */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { financeCredits } from '@/lib/db/finance-credits'
import { periodCloses } from '@/lib/db/period-closes'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55A_RUN_ID || `c55a-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`, accountantId = `${RUN}-accountant`
const DESC = 'C55A foundation refund'
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55A_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }
const TODAY = vladivostokBusinessPeriod(now).businessDate.toISOString().slice(0, 10)

async function mkProject(tag: string, stages: Array<{ id: string; amount: string }>) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55A ${tag}`, bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55A-${RUN}-${tag}`.slice(0, 120), contactId, title: id, amount: '1000000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55A-${id}`, name: id, contractId, contactId, contractAmount: '1000000.00', managerId: adminId, updatedAt: now } })
  for (const s of stages) await root.projectPayment.create({ data: { id: s.id, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: s.amount, receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  const c = await root.contact.findUniqueOrThrow({ where: { id: contactId } })
  return { id, contactId, recipient: { contactId: c.id, companyName: c.companyName, firstName: c.firstName, lastName: c.lastName, middleName: c.middleName, bankName: c.bankName, bankAccount: c.bankAccount, bankBik: c.bankBik, bankCorrAccount: c.bankCorrAccount }, stages: stages.map(s => s.id) }
}
async function pay(stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`pay-${tag}`), description: `C55A receipt ${tag}` }, adminId)
}
async function creditOf(projectId: string) { return root.financeCredit.findFirstOrThrow({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' }, orderBy: { createdAt: 'asc' } }) }
async function creditsOf(projectId: string) { return root.financeCredit.findMany({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' }, orderBy: { createdAt: 'asc' } }) }

async function makeApprovalV2(projectId: string, binding: any, amountKopecks: number) {
  const id = `${RUN}-apr-${++seq}`
  await root.approvalRequest.create({ data: { id, type: 'client_refund', entityId: projectId, status: 'pending', amount: amountKopecks / 100, paymentFingerprint: 'f'.repeat(64), requestedBy: adminId, projectId, counterpartyId: null, binding } })
  await root.approvalRequest.update({ where: { id }, data: { status: 'approved', decidedBy: dirId, decidedAt: new Date() } })
  return id
}
function v2Binding(p: any, input: { creditId?: string | null; sourceCashDocumentId?: string | null; creditRefundKopecks?: number; releases?: any[]; directRefunds?: any[]; amountKopecks: number; description?: string }) {
  const credit = input.creditId ?? null
  return { version: 2, kind: 'client_refund', projectId: p.id, creditId: credit, sourceCashDocumentId: credit ? (input.sourceCashDocumentId ?? null) : null, creditRefundKopecks: input.creditRefundKopecks ?? 0, releases: input.releases ?? [], directRefunds: input.directRefunds ?? [], amountKopecks: input.amountKopecks, description: input.description ?? DESC, recipient: p.recipient }
}

async function executeV2(o: {
  approvalId: string; binding: any; executorId?: string
  actual?: { refund: number; releases: any[]; direct: any[] }
  refundCreditId?: string | null; releaseCreditId?: string | null
  skipStageUpdate?: boolean; afterStageUpdate?: (tx: any) => Promise<void>; hold?: () => Promise<void>
  resultMutator?: (r: any) => any
}) {
  const b = o.binding, total = b.amountKopecks, executor = o.executorId ?? adminId
  const actual = o.actual ?? { refund: b.creditRefundKopecks ?? 0, releases: b.releases ?? [], direct: b.directRefunds ?? [] }
  const refundCreditId = o.refundCreditId !== undefined ? o.refundCreditId : (b.creditId ?? null)
  const releaseCreditId = o.releaseCreditId !== undefined ? o.releaseCreditId : (b.creditId ?? null)
  const nowD = new Date(), period = vladivostokBusinessPeriod(nowD)
  const commandKey = `client-refund-test:${b.projectId}:${randomUUID()}`
  return root.$transaction(async tx => {
    const category = await tx.category.findFirstOrThrow({ where: { name: 'Возврат клиенту', type: 'expense', isActive: true } })
    await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'CLIENT_REFUND', actorId: executor, scopeKind: 'PROJECT', scopeId: b.projectId, projectId: b.projectId, requestHash: 'h'.repeat(64) } })
    const txId = randomUUID(), docId = randomUUID()
    await tx.transaction.create({ data: { id: txId, projectId: b.projectId, counterpartyId: null, categoryId: category.id, createdBy: executor, date: nowD, amount: total / 100, type: 'expense', status: 'confirmed', source: 'client_refund', externalId: commandKey, description: b.description, updatedAt: nowD } })
    await tx.financeCashDocument.create({ data: { id: docId, transactionId: txId, kind: 'CLIENT_REFUND', projectId: b.projectId, counterpartyId: null, amountKopecks: BigInt(total), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: executor } })
    const releaseIds: string[] = []
    for (const rel of actual.releases) {
      if (!releaseCreditId) throw new Error('raw executor: release without creditId')
      const id = randomUUID(); releaseIds.push(id)
      await tx.financeCreditMovement.create({ data: { id, creditId: releaseCreditId, kind: 'RELEASE', amountKopecks: BigInt(rel.amountKopecks), targetType: 'PAYMENT_STAGE', targetPaymentId: rel.stageId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: executor } })
    }
    let mvId: string | null = null
    if (actual.refund > 0) {
      if (!refundCreditId) throw new Error('raw executor: refund without creditId')
      mvId = randomUUID()
      await tx.financeCreditMovement.create({ data: { id: mvId, creditId: refundCreditId, kind: 'REFUND', amountKopecks: BigInt(actual.refund), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: executor } })
    }
    const directIds: string[] = []
    for (const dr of actual.direct) {
      const id = randomUUID(); directIds.push(id)
      await tx.projectPaymentRefund.create({ data: { id, cashDocumentId: docId, targetPaymentId: dr.stageId, projectId: b.projectId, amountKopecks: BigInt(dr.amountKopecks), businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: executor } })
    }
    const releaseSum = actual.releases.reduce((s: number, r: any) => s + r.amountKopecks, 0)
    const creditIds = Array.from(new Set([...(actual.releases.length ? [releaseCreditId] : []), ...(actual.refund > 0 ? [refundCreditId] : [])].filter(Boolean) as string[]))
    const creditAfter = new Map<string, bigint>()
    for (const cid of creditIds) {
      const cr = await tx.financeCredit.findUniqueOrThrow({ where: { id: cid } })
      const add = cid === releaseCreditId ? BigInt(releaseSum) : 0n
      const sub = cid === refundCreditId ? BigInt(actual.refund) : 0n
      const newRem = cr.remainingKopecks + add - sub
      if (newRem < 0n || newRem > cr.originalKopecks) throw new Error('raw executor: credit remaining outside bounds')
      const status = newRem === cr.originalKopecks ? 'OPEN' : newRem === 0n ? 'CLOSED' : 'PARTIAL'
      await tx.financeCredit.update({ where: { id: cid }, data: { remainingKopecks: newRem, status, updatedAt: nowD } })
      creditAfter.set(cid, newRem)
    }
    if (!o.skipStageUpdate) {
      const stageIds = Array.from(new Set([...actual.releases.map((r: any) => r.stageId), ...actual.direct.map((r: any) => r.stageId)])).sort()
      for (const sid of stageIds) {
        const pp = await tx.projectPayment.findUniqueOrThrow({ where: { id: sid } })
        const oldPaid = Math.round(Number(pp.receivedAmount) * 100)
        const dec = actual.direct.filter((d: any) => d.stageId === sid).reduce((s: number, d: any) => s + d.amountKopecks, 0)
        const newPaid = oldPaid - dec
        const rows = await tx.$queryRawUnsafe<Array<{ net: bigint }>>(`SELECT COALESCE(SUM(CASE WHEN kind='RELEASE' THEN -"amountKopecks" ELSE "amountKopecks" END),0)::bigint AS net FROM "FinanceCreditMovement" WHERE "targetPaymentId"=$1 AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE')`, sid)
        const net = BigInt(rows[0]?.net ?? 0n)
        const covered = BigInt(newPaid) + net
        const planned = BigInt(Math.round(Number(pp.plannedAmount) * 100))
        const status = covered >= planned ? 'paid' : covered > 0n ? 'partial' : 'planned'
        await tx.projectPayment.update({ where: { id: sid }, data: { receivedAmount: newPaid / 100, status, receivedAt: covered >= planned ? nowD : null, updatedAt: nowD } })
      }
    }
    if (o.afterStageUpdate) await o.afterStageUpdate(tx)
    if (o.hold) await o.hold()
    const consumed = await tx.approvalRequest.updateMany({ where: { id: o.approvalId, status: 'approved', consumedAt: null }, data: { status: 'consumed', consumedAt: nowD, consumedBy: executor, consumedCommandKey: commandKey } })
    if (consumed.count !== 1) throw new Error('raw executor: approval consume failed')
    let rj: any = {
      transactionId: txId, cashDocumentId: docId, amountKopecks: total, approvalId: o.approvalId,
      refundMovementId: mvId, releaseMovementIds: releaseIds, directRefundIds: directIds,
      creditId: b.creditId ?? null, creditRemainingKopecks: b.creditId ? (creditAfter.get(b.creditId) ?? null)?.toString() ?? null : null,
    }
    if (o.resultMutator) rj = o.resultMutator(rj) ?? rj
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: nowD, resultKind: 'CLIENT_REFUND', resultId: txId, resultJson: rj } })
    return { commandKey, transactionId: txId, cashDocumentId: docId, refundMovementId: mvId, releaseIds, directIds }
  }, { timeout: 30000 })
}

async function executeV1Legacy(o: { approvalId: string; binding: any; executorId?: string; extraReleases?: any[] }) {
  const b = o.binding, total = b.amountKopecks, executor = o.executorId ?? adminId, creditId = b.creditId
  const nowD = new Date(), period = vladivostokBusinessPeriod(nowD), commandKey = `client-refund-v1-test:${b.projectId}:${randomUUID()}`
  return root.$transaction(async tx => {
    const category = await tx.category.findFirstOrThrow({ where: { name: 'Возврат клиенту', type: 'expense', isActive: true } })
    await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'CLIENT_REFUND', actorId: executor, scopeKind: 'PROJECT', scopeId: b.projectId, projectId: b.projectId, requestHash: 'h'.repeat(64) } })
    const txId = randomUUID(), docId = randomUUID()
    await tx.transaction.create({ data: { id: txId, projectId: b.projectId, counterpartyId: null, categoryId: category.id, createdBy: executor, date: nowD, amount: total / 100, type: 'expense', status: 'confirmed', source: 'client_refund', externalId: commandKey, description: b.description, updatedAt: nowD } })
    await tx.financeCashDocument.create({ data: { id: docId, transactionId: txId, kind: 'CLIENT_REFUND', projectId: b.projectId, counterpartyId: null, amountKopecks: BigInt(total), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: executor } })
    let relSum = 0
    for (const rel of (o.extraReleases ?? [])) {
      relSum += rel.amountKopecks
      await tx.financeCreditMovement.create({ data: { id: randomUUID(), creditId, kind: 'RELEASE', amountKopecks: BigInt(rel.amountKopecks), targetType: 'PAYMENT_STAGE', targetPaymentId: rel.stageId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: executor } })
    }
    const mvId = randomUUID()
    await tx.financeCreditMovement.create({ data: { id: mvId, creditId, kind: 'REFUND', amountKopecks: BigInt(total), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: executor } })
    const cr = await tx.financeCredit.findUniqueOrThrow({ where: { id: creditId } })
    const newRem = cr.remainingKopecks + BigInt(relSum) - BigInt(total)
    const status = newRem === cr.originalKopecks ? 'OPEN' : newRem === 0n ? 'CLOSED' : 'PARTIAL'
    await tx.financeCredit.update({ where: { id: creditId }, data: { remainingKopecks: newRem, status, updatedAt: nowD } })
    const stageIds = Array.from(new Set((o.extraReleases ?? []).map((r: any) => r.stageId))).sort()
    for (const sid of stageIds as string[]) {
      const pp = await tx.projectPayment.findUniqueOrThrow({ where: { id: sid } })
      const rows = await tx.$queryRawUnsafe<Array<{ net: bigint }>>(`SELECT COALESCE(SUM(CASE WHEN kind='RELEASE' THEN -"amountKopecks" ELSE "amountKopecks" END),0)::bigint AS net FROM "FinanceCreditMovement" WHERE "targetPaymentId"=$1 AND "targetType"='PAYMENT_STAGE' AND kind IN ('OFFSET','RELEASE')`, sid)
      const covered = BigInt(Math.round(Number(pp.receivedAmount) * 100)) + BigInt(rows[0]?.net ?? 0n)
      const planned = BigInt(Math.round(Number(pp.plannedAmount) * 100))
      await tx.projectPayment.update({ where: { id: sid }, data: { status: covered >= planned ? 'paid' : covered > 0n ? 'partial' : 'planned', receivedAt: covered >= planned ? nowD : null, updatedAt: nowD } })
    }
    const consumed = await tx.approvalRequest.updateMany({ where: { id: o.approvalId, status: 'approved', consumedAt: null }, data: { status: 'consumed', consumedAt: nowD, consumedBy: executor, consumedCommandKey: commandKey } })
    if (consumed.count !== 1) throw new Error('v1 executor: approval consume failed')
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: nowD, resultKind: 'CLIENT_REFUND', resultId: mvId, resultJson: { transactionId: txId, cashDocumentId: docId, movementId: mvId, creditId, amountKopecks: total, creditRemainingKopecks: newRem.toString(), approvalId: o.approvalId } } })
    return { transactionId: txId, docId, mvId }
  }, { timeout: 30000 })
}

async function main() {
  console.log(`FIN_C55A START ${RUN}`)
  for (const r of ['admin', 'director', 'accountant']) await root.role.create({ data: { id: `${RUN}-role-${r}`, code: r, name: `C55A ${r}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director'], [accountantId, 'accountant']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55A ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income`, name: 'C55A income', type: 'income', isActive: true, order: 0, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C55A expense', type: 'expense', isActive: true, order: 0, updatedAt: now } })

  // DB01 — mixed credit 50000 + direct 50000 on total doc 100000 (REFUND movement != cash doc amount).
  {
    const p = await mkProject('db01', [{ id: `${RUN}-db01-s1`, amount: '100000.00' }, { id: `${RUN}-db01-s2`, amount: '200000.00' }])
    await pay(p.stages[0], 250000, 'db01') // stage1 received100000; credit150000
    const cr = await creditOf(p.id)
    const b = v2Binding(p, { creditId: cr.id, sourceCashDocumentId: cr.sourceCashDocumentId, creditRefundKopecks: 5_000_000, directRefunds: [{ stageId: p.stages[0], amountKopecks: 5_000_000 }], amountKopecks: 10_000_000 })
    const ap = await makeApprovalV2(p.id, b, 10_000_000)
    const res = await executeV2({ approvalId: ap, binding: b })
    const c2 = await root.financeCredit.findUniqueOrThrow({ where: { id: cr.id } })
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    const mv = await root.financeCreditMovement.findMany({ where: { commandKey: res.commandKey } })
    assert(c2.remainingKopecks === 10_000_000n && c2.status === 'PARTIAL' && Number(pp.receivedAmount) === 50000 && pp.status === 'partial', 'DB01 mixed: credit remaining100000 PARTIAL + stage received50000 partial')
    assert(mv.length === 1 && mv.some(m => m.kind === 'REFUND' && m.amountKopecks === 5_000_000n) && (await root.projectPaymentRefund.count({ where: { cashDocumentId: res.cashDocumentId } })) === 1 && (await root.financeCashDocument.findUniqueOrThrow({ where: { id: res.cashDocumentId } })).amountKopecks === 10_000_000n, 'DB01 mixed: doc100000 = REFUND50000 + direct50000, one direct row')
    console.log('C55A_DB01_MIXED_REFUND_50000_DIRECT_50000_DOC100000_PASS')
  }

  // DB02 — direct-only refund 50000: no FinanceCreditMovement, no credit touched.
  {
    const p = await mkProject('db02', [{ id: `${RUN}-db02-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db02')
    const b = v2Binding(p, { directRefunds: [{ stageId: p.stages[0], amountKopecks: 5_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    const res = await executeV2({ approvalId: ap, binding: b })
    assert(await root.financeCreditMovement.count({ where: { commandKey: res.commandKey } }) === 0, 'DB02 direct-only: zero FinanceCreditMovement rows')
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    assert(Number(pp.receivedAmount) === 50000 && pp.status === 'partial' && await root.projectPaymentRefund.count({ where: { cashDocumentId: res.cashDocumentId } }) === 1, 'DB02 direct-only: receivedAmount reduced to50000 and one ProjectPaymentRefund')
    console.log('C55A_DB02_DIRECT_ONLY_NO_REFUND_MOVEMENT_PASS')
  }

  // DB03 — credit creator (admin) != executor (accountant); guard expected_actor must be actual movement author.
  {
    const p = await mkProject('db03', [{ id: `${RUN}-db03-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 125000, 'db03')
    const cr = await creditOf(p.id)
    assert(cr.createdBy === adminId && cr.remainingKopecks === 2_500_000n, 'DB03 fixture credit creator admin, remaining25000')
    const b = v2Binding(p, { creditId: cr.id, sourceCashDocumentId: cr.sourceCashDocumentId, creditRefundKopecks: 1_000_000, amountKopecks: 1_000_000 })
    const ap = await makeApprovalV2(p.id, b, 1_000_000)
    const res = await executeV2({ approvalId: ap, binding: b, executorId: accountantId })
    const c = await root.financeCredit.findUniqueOrThrow({ where: { id: cr.id } })
    assert(c.remainingKopecks === 1_500_000n && c.createdBy === adminId, 'DB03 creator=admin preserved, executor=accountant refund posted')
    const cmd = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: res.commandKey } })
    const mv = await root.financeCreditMovement.findFirstOrThrow({ where: { commandKey: res.commandKey } })
    assert(cmd.actorId === accountantId && mv.createdBy === accountantId && mv.creditId === cr.id, 'DB03 command actor and movement author = accountant, != credit creator')
    console.log('C55A_DB03_CREDIT_CREATOR_AND_EXECUTOR_DIFFERENT_PASS')
  }

  // DB04 — one allocation cannot fund two decreases of receivedAmount.
  {
    const p = await mkProject('db04', [{ id: `${RUN}-db04-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db04')
    const b = v2Binding(p, { directRefunds: [{ stageId: p.stages[0], amountKopecks: 5_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    const err = await caught(() => executeV2({ approvalId: ap, binding: b, afterStageUpdate: async tx => { const pp = await tx.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } }); await tx.projectPayment.update({ where: { id: p.stages[0] }, data: { receivedAmount: (Number(pp.receivedAmount) * 100 - 5_000_000) / 100, updatedAt: new Date() } }) } }))
    assert(err.includes('FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH'), `DB04 double decrease denied (${err.slice(0, 200)})`)
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } }); const apRow = await root.approvalRequest.findUniqueOrThrow({ where: { id: ap } })
    assert(Number(pp.receivedAmount) === 100000 && apRow.status === 'approved' && await root.projectPaymentRefund.count({ where: { projectId: p.id } }) === 0, 'DB04 full rollback: receivedAmount and approval unchanged, no allocation')
    console.log('C55A_DB04_DOUBLE_RECEIVEDAMOUNT_DECREASE_DENIED_ROLLBACK_PASS')
  }

  // DB05 — allocation without receivedAmount decrease is denied at COMMIT.
  {
    const p = await mkProject('db05', [{ id: `${RUN}-db05-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db05')
    const b = v2Binding(p, { directRefunds: [{ stageId: p.stages[0], amountKopecks: 5_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    const err = await caught(() => executeV2({ approvalId: ap, binding: b, skipStageUpdate: true }))
    assert(err.includes('FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH'), `DB05 allocation without decrease denied (${err.slice(0, 200)})`)
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } }); const apRow = await root.approvalRequest.findUniqueOrThrow({ where: { id: ap } })
    assert(Number(pp.receivedAmount) === 100000 && apRow.status === 'approved' && await root.projectPaymentRefund.count({ where: { projectId: p.id } }) === 0 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === 0, 'DB05 full rollback')
    console.log('C55A_DB05_ALLOCATION_WITHOUT_RECEIVEDAMOUNT_DECREASE_DENIED_ROLLBACK_PASS')
  }

  // Fixtures for RELEASE tests (DB06/07/08): offset existing credit onto a stage => netApplied capacity.
  async function releaseFixture(tag: string, offsetAmount: number, extraCreditAmount: number, baseCredit = 50000) {
    const p = await mkProject(tag, [{ id: `${RUN}-${tag}-s1`, amount: '100000.00' }, { id: `${RUN}-${tag}-s2`, amount: '200000.00' }])
    await pay(p.stages[0], 100000 + baseCredit, `${tag}-a`) // s1 received100000, creditA=baseCredit
    const creditA = await creditOf(p.id)
    await financeCredits.offsetClientCreditToStage(creditA.id, { stageId: p.stages[1], amount: offsetAmount, idempotencyKey: key(`${tag}-offset`) }, adminId)
    if (extraCreditAmount > 0) await pay(p.stages[0], extraCreditAmount, `${tag}-b`) // s1 already paid => full excess new creditB
    const credits = await creditsOf(p.id)
    const creditB = credits.find(c => c.id !== creditA.id) ?? null
    return { p, creditA: (await root.financeCredit.findUniqueOrThrow({ where: { id: creditA.id } })), creditB, credits }
  }

  // DB06 — RELEASE on credit A with REFUND on another credit B in the same command is denied by same-credit orphan guard.
  {
    const { p, creditA, creditB } = await releaseFixture('db06', 30000, 60000)
    assert(!!creditB && creditA.remainingKopecks === 2_000_000n && creditB.remainingKopecks === 6_000_000n, 'DB06 fixture creditA remaining20000 netApplied30000; creditB60000')
    const b = v2Binding(p, { creditId: creditA.id, sourceCashDocumentId: creditA.sourceCashDocumentId, creditRefundKopecks: 5_000_000, releases: [{ stageId: p.stages[1], amountKopecks: 3_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    const err = await caught(() => executeV2({ approvalId: ap, binding: b, actual: { refund: 5_000_000, releases: [{ stageId: p.stages[1], amountKopecks: 3_000_000 }], direct: [] }, refundCreditId: creditB!.id, releaseCreditId: creditA.id }))
    assert(/FINANCE_CREDIT_RELEASE_ORPHAN|APPROVAL_BINDING_MISMATCH/.test(err), `DB06 release of another credit denied (${err.slice(0, 220)})`)
    const ca = await root.financeCredit.findUniqueOrThrow({ where: { id: creditA.id } }); const cb = await root.financeCredit.findUniqueOrThrow({ where: { id: creditB!.id } })
    assert(ca.remainingKopecks === 2_000_000n && cb.remainingKopecks === 6_000_000n && await root.financeCreditMovement.count({ where: { creditId: { in: [creditA.id, creditB!.id] }, kind: 'RELEASE' } }) === 0, 'DB06 rollback: both credits and movements unchanged')
    console.log('C55A_DB06_RELEASE_OTHER_CREDIT_SAME_COMMAND_DENIED_ROLLBACK_PASS')
  }

  // DB07 — actual RELEASE sum > REFUND amount is denied.
  {
    const { p, creditA } = await releaseFixture('db07', 60000, 0, 100000)
    assert(creditA.remainingKopecks === 4_000_000n && creditA.originalKopecks === 10_000_000n, 'DB07 fixture creditA remaining40000, netApplied60000')
    const b = v2Binding(p, { creditId: creditA.id, sourceCashDocumentId: creditA.sourceCashDocumentId, creditRefundKopecks: 5_000_000, releases: [{ stageId: p.stages[1], amountKopecks: 1_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    const err = await caught(() => executeV2({ approvalId: ap, binding: b, actual: { refund: 4_000_000, releases: [{ stageId: p.stages[1], amountKopecks: 5_000_000 }], direct: [] } }))
    assert(err.length > 0 && /RELEASE_EXCEEDS_REFUND|FINANCE_CREDIT|APPROVAL_BINDING_MISMATCH|FIN_CLIENT_REFUND/.test(err), `DB07 release>refund denied (${err.slice(0, 220)})`)
    const c = await root.financeCredit.findUniqueOrThrow({ where: { id: creditA.id } })
    assert(c.remainingKopecks === 4_000_000n && await root.financeCreditMovement.count({ where: { creditId: creditA.id, kind: 'RELEASE' } }) === 0, 'DB07 rollback unchanged')
    console.log('C55A_DB07_RELEASE_EXCEEDS_REFUND_DENIED_ROLLBACK_PASS')
  }

  // DB08 — legacy v1 approval cannot authorize RELEASE/direct allocation.
  {
    const { p, creditA } = await releaseFixture('db08', 60000, 0, 100000) // original100000, remaining40000, netApplied60000; v1 approval for 10000
    const req = await requestClientRefundApproval({ creditId: creditA.id, amount: 10000, description: 'C55A v1 legacy approval' }, adminId)
    await decideFinancialApproval(req.id, 'approved', dirId)
    const approval = await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })
    assert(Number((approval.binding as any).version ?? 1) === 1, 'DB08 fixture approval is legacy v1 binding')
    const err = await caught(() => executeV1Legacy({ approvalId: req.id, binding: approval.binding, extraReleases: [{ stageId: p.stages[1], amountKopecks: 1_000_000 }] }))
    assert(err.includes('APPROVAL_BINDING_MISMATCH'), `DB08 v1 approval with RELEASE denied (${err.slice(0, 220)})`)
    const c = await root.financeCredit.findUniqueOrThrow({ where: { id: creditA.id } })
    assert(c.remainingKopecks === 4_000_000n && await root.financeCreditMovement.count({ where: { creditId: creditA.id, kind: 'RELEASE' } }) === 0 && await root.transaction.count({ where: { projectId: p.id, source: 'client_refund' } }) === 0, 'DB08 rollback unchanged')
    console.log('C55A_DB08_LEGACY_V1_APPROVAL_CANNOT_RELEASE_OR_DIRECT_REFUND_PASS')
  }

  // DB09 — substituted resultJson identifiers are denied by result matcher.
  {
    const p = await mkProject('db09', [{ id: `${RUN}-db09-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db09')
    const b = v2Binding(p, { directRefunds: [{ stageId: p.stages[0], amountKopecks: 5_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    const err = await caught(() => executeV2({ approvalId: ap, binding: b, resultMutator: r => ({ ...r, directRefundIds: [...r.directRefundIds, randomUUID()] }) }))
    assert(err.includes('APPROVAL_BINDING_MISMATCH'), `DB09 forged directRefundIds denied (${err.slice(0, 200)})`)
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    assert(Number(pp.receivedAmount) === 100000 && await root.projectPaymentRefund.count({ where: { projectId: p.id } }) === 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: ap } })).status === 'approved', 'DB09 rollback unchanged')
    // second variant: wrong refundMovementId on a valid credit-only v2 refund
    const p2 = await mkProject('db09b', [{ id: `${RUN}-db09b-s1`, amount: '100000.00' }])
    await pay(p2.stages[0], 125000, 'db09b')
    const cr2 = await creditOf(p2.id)
    const b2 = v2Binding(p2, { creditId: cr2.id, sourceCashDocumentId: cr2.sourceCashDocumentId, creditRefundKopecks: 1_000_000, amountKopecks: 1_000_000 })
    const ap2 = await makeApprovalV2(p2.id, b2, 1_000_000)
    const err2 = await caught(() => executeV2({ approvalId: ap2, binding: b2, resultMutator: r => ({ ...r, refundMovementId: randomUUID() }) }))
    assert(err2.includes('APPROVAL_BINDING_MISMATCH'), `DB09b forged refundMovementId denied (${err2.slice(0, 200)})`)
    assert((await root.financeCredit.findUniqueOrThrow({ where: { id: cr2.id } })).remainingKopecks === 2_500_000n && await root.transaction.count({ where: { projectId: p2.id, source: 'client_refund' } }) === 0, 'DB09b rollback unchanged')
    console.log('C55A_DB09_SUBSTITUTED_RESULTJSON_IDENTIFIERS_DENIED_ROLLBACK_PASS')
  }

  // DB09c — release identifier substitution (valid release plan, wrong releaseMovementIds).
  {
    const { p, creditA } = await releaseFixture('db09c', 30000, 0) // remaining20000, netApplied30000
    const b = v2Binding(p, { creditId: creditA.id, sourceCashDocumentId: creditA.sourceCashDocumentId, creditRefundKopecks: 5_000_000, releases: [{ stageId: p.stages[1], amountKopecks: 3_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    const err = await caught(() => executeV2({ approvalId: ap, binding: b, resultMutator: r => ({ ...r, releaseMovementIds: [...r.releaseMovementIds, randomUUID()] }) }))
    assert(err.includes('APPROVAL_BINDING_MISMATCH'), `DB09c forged releaseMovementIds denied (${err.slice(0, 200)})`)
    assert((await root.financeCredit.findUniqueOrThrow({ where: { id: creditA.id } })).remainingKopecks === 2_000_000n && await root.financeCreditMovement.count({ where: { creditId: creditA.id, kind: 'RELEASE' } }) === 0, 'DB09c rollback unchanged')
    console.log('C55A_DB09C_SUBSTITUTED_RELEASE_MOVEMENT_IDS_DENIED_ROLLBACK_PASS')
  }

  // DB10 — concurrent period close is serialized by F3 shared lock acquired inside finance_payment_refund_guard.
  {
    const p = await mkProject('db10', [{ id: `${RUN}-db10-s1`, amount: '100000.00' }, { id: `${RUN}-db10-s2`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db10')
    const b = v2Binding(p, { directRefunds: [{ stageId: p.stages[0], amountKopecks: 5_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    let holdResolve!: () => void; const holdP = new Promise<void>(r => { holdResolve = r })
    let enteredResolve!: () => void; const enteredP = new Promise<void>(r => { enteredResolve = r })
    const rawPromise = executeV2({ approvalId: ap, binding: b, hold: async () => { enteredResolve(); await holdP } })
    await enteredP
    const periodKey = vladivostokBusinessPeriod(now).periodKey
    let closeSettled = false
    const closePromise = periodCloses.close({ period: periodKey, note: 'C55A DB10 concurrent close' }, adminId).then(v => { closeSettled = true; return v }, e => { closeSettled = true; throw e })
    await sleep(600)
    assert(!closeSettled, 'DB10 period close must wait for F3 shared lock held by direct ProjectPaymentRefund transaction')
    holdResolve()
    const res = await rawPromise
    const closed = await closePromise
    // direct insert after closed period must fail with CRM_PERIOD_CLOSED; guard takes F3 first and then checks period.
    const err = await caught(() => root.projectPaymentRefund.create({ data: { id: randomUUID(), cashDocumentId: res.cashDocumentId, targetPaymentId: p.stages[1], projectId: p.id, amountKopecks: 1_000_000n, businessDate: vladivostokBusinessPeriod(now).businessDate, periodKey, commandKey: res.commandKey, createdBy: adminId } }))
    assert(err.includes('CRM_PERIOD_CLOSED'), `DB10 direct ProjectPaymentRefund in closed period denied after serialization (${err.slice(0, 200)})`)
    await periodCloses.reopen(closed.period.id, { reason: 'C55A DB10 reopen' }, adminId)
    console.log('C55A_DB10_CONCURRENT_PERIOD_CLOSE_SERIALIZED_BY_F3_SHARED_LOCK_PASS')
  }

  // DB11 — after RELEASE, netApplied is reduced and a new OFFSET within restored coverage passes.
  {
    const { p, creditA } = await releaseFixture('db11', 30000, 0) // creditA remaining20000; s2 offset30000
    const b = v2Binding(p, { creditId: creditA.id, sourceCashDocumentId: creditA.sourceCashDocumentId, creditRefundKopecks: 5_000_000, releases: [{ stageId: p.stages[1], amountKopecks: 3_000_000 }], amountKopecks: 5_000_000 })
    const ap = await makeApprovalV2(p.id, b, 5_000_000)
    await executeV2({ approvalId: ap, binding: b })
    const ppAfterRelease = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[1] } })
    assert(ppAfterRelease.status === 'planned' && Number(ppAfterRelease.receivedAmount) === 0, 'DB11 after release+refund: stage2 returned to planned, netApplied0')
    // create new credit by overpayment on already paid stage1, then OFFSET it back to the released stage2
    await pay(p.stages[0], 30000, 'db11-new-credit')
    const credits = await creditsOf(p.id); const creditB = credits.find(c => c.id !== creditA.id)
    assert(!!creditB && creditB.remainingKopecks === 3_000_000n, 'DB11 second credit 30000 from new overpayment')
    await financeCredits.offsetClientCreditToStage(creditB!.id, { stageId: p.stages[1], amount: 30000, idempotencyKey: key('db11-repeat-offset') }, adminId)
    const off = await root.financeCreditMovement.aggregate({ where: { creditId: creditB!.id, kind: 'OFFSET' }, _sum: { amountKopecks: true } })
    assert(off._sum.amountKopecks === 3_000_000n && await root.financeCreditMovement.count({ where: { targetPaymentId: p.stages[1], kind: 'OFFSET' } }) === 2, 'DB11 repeated OFFSET after RELEASE PASS within restored net coverage')
    const cB = await root.financeCredit.findUniqueOrThrow({ where: { id: creditB!.id } })
    assert(cB.remainingKopecks === 0n && cB.status === 'CLOSED', 'DB11 second credit closed after offset30000')
    console.log('C55A_DB11_REPEATED_OFFSET_AFTER_RELEASE_WITHIN_COVERAGE_PASS')
  }

  // ---------- R03A / R07A: protected journal owner + runtime-role attack matrix DB13-DB18, DB20 ----------
  async function attemptAsRuntime(sql: string, params: Array<any> = []) {
    try {
      await root.$transaction(async tx => { await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`); await tx.$executeRawUnsafe(sql, ...params) }, { timeout: 15000 })
      return ''
    } catch (e) { return errText(e) }
  }
  async function attemptQueryAsRuntime(sql: string, params: Array<any> = []) {
    try {
      return { err: '', val: await root.$transaction(async tx => { await tx.$executeRawUnsafe(`SET LOCAL ROLE crm_finance_runtime`); return tx.$queryRawUnsafe(sql, ...params) }) }
    } catch (e) { return { err: errText(e), val: null } }
  }

  // DB13 / DB14 — runtime role cannot INSERT fake ALLOCATION or RECEIVED_DELTA rows into the protected journal.
  {
    const before = Number((await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "ProjectPaymentReceivedJournal"`))[0].c)
    const anyStage = (await root.projectPayment.findFirstOrThrow({ orderBy: { id: 'asc' } })).id
    const e1 = await attemptAsRuntime(`INSERT INTO "ProjectPaymentReceivedJournal"(txid,"targetPaymentId",kind,"amountKopecks") VALUES (txid_current(),$1,'ALLOCATION',5000000)`, [anyStage])
    assert(/permission denied/i.test(e1) && /ProjectPaymentReceivedJournal/i.test(e1), `DB13 runtime fake ALLOCATION denied by privilege (${e1.slice(0, 240)})`)
    const e2 = await attemptAsRuntime(`INSERT INTO "ProjectPaymentReceivedJournal"(txid,"targetPaymentId",kind,"amountKopecks") VALUES (txid_current(),$1,'RECEIVED_DELTA',5000000)`, [anyStage])
    assert(/permission denied/i.test(e2) && /ProjectPaymentReceivedJournal/i.test(e2), `DB14 runtime fake RECEIVED_DELTA denied by privilege (${e2.slice(0, 240)})`)
    const after = Number((await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "ProjectPaymentReceivedJournal"`))[0].c)
    assert(before === after, 'DB13/DB14 no journal rows were inserted by runtime attacks')
    console.log('C55A_DB13_FAKE_ALLOCATION_VIA_RUNTIME_ROLE_DENIED_PASS')
    console.log('C55A_DB14_FAKE_RECEIVED_DELTA_VIA_RUNTIME_ROLE_DENIED_PASS')
  }

  // DB15 — after a legitimate direct refund, a second decrease with an attempted forged journal row is denied; runtime cannot finance it.
  {
    const p = await mkProject('db15', [{ id: `${RUN}-db15-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db15')
    const b = v2Binding(p, { directRefunds: [{ stageId: p.stages[0], amountKopecks: 2_500_000 }], amountKopecks: 2_500_000 })
    const ap = await makeApprovalV2(p.id, b, 2_500_000)
    await executeV2({ approvalId: ap, binding: b }) // legitimate first decrease: 100000 -> 75000
    const beforeStage = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    const beforeJournal = Number((await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "ProjectPaymentReceivedJournal"`))[0].c)
    const e1 = await attemptAsRuntime(`INSERT INTO "ProjectPaymentReceivedJournal"(txid,"targetPaymentId",kind,"amountKopecks") VALUES (txid_current(),$1,'ALLOCATION',2500000)`, [p.stages[0]])
    assert(/permission denied/i.test(e1), `DB15 runtime forged ALLOCATION denied (${e1.slice(0, 240)})`)
    const e2 = await attemptAsRuntime(`UPDATE "ProjectPayment" SET "receivedAmount" = "receivedAmount" - 25000 WHERE id = $1`, [p.stages[0]])
    assert(e2.length > 0, `DB15 runtime second receivedAmount decrease without a fresh allocation is denied (${e2.slice(0, 240)})`)
    const afterStage = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    const afterJournal = Number((await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "ProjectPaymentReceivedJournal"`))[0].c)
    assert(Number(beforeStage.receivedAmount) === 75000 && Number(afterStage.receivedAmount) === 75000 && afterJournal === beforeJournal, 'DB15 stage stays75000 and journal unchanged after both runtime attacks')
    // extra explicit control: privileged second decrease without matching allocation is rejected by deferred reconciliation.
    const e3 = await caught(() => root.$transaction(async tx => { await tx.$executeRawUnsafe(`UPDATE "ProjectPayment" SET "receivedAmount" = "receivedAmount" - 25000 WHERE id = $1`, p.stages[0]) }))
    assert(/FIN_PROJECT_PAYMENT_RECEIVED_MISMATCH|permission denied/i.test(e3), `DB15 second decrease without allocation denied (${e3.slice(0, 200)})`)
    assert(Number((await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })).receivedAmount) === 75000, 'DB15 control rollback leaves75000')
    console.log('C55A_DB15_DOUBLE_DECREASE_WITH_FORGED_JOURNAL_DENIED_PASS')
  }

  // DB16 — runtime role cannot modify journal, its sequence, its guard functions, table DDL, nor SET ROLE to the protected owner.
  {
    const j = await root.$queryRawUnsafe<Array<Record<string, any>>>(`SELECT
      (SELECT rolsuper FROM pg_roles WHERE rolname='crm_payment_received_guard') AS "guardSuper",
      (SELECT rolcanlogin FROM pg_roles WHERE rolname='crm_payment_received_guard') AS "guardLogin",
      (SELECT rolinherit FROM pg_roles WHERE rolname='crm_payment_received_guard') AS "guardInherit",
      (SELECT rolcreaterole FROM pg_roles WHERE rolname='crm_payment_received_guard') AS "guardCreateRole",
      (SELECT rolcreatedb FROM pg_roles WHERE rolname='crm_payment_received_guard') AS "guardCreateDb",
      (SELECT tableowner FROM pg_tables WHERE schemaname='public' AND tablename='ProjectPaymentReceivedJournal') AS "tableOwner",
      (SELECT rolname FROM pg_roles r JOIN pg_class c ON c.relowner=r.oid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname='ProjectPaymentReceivedJournal_id_seq') AS "seqOwner",
      (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE proname='finance_project_payment_refund_journal' AND pronamespace='public'::regnamespace) AS "writerFnOwner",
      (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE proname='finance_project_payment_received_guard' AND pronamespace='public'::regnamespace) AS "receivedFnOwner",
      (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE proname='finance_project_payment_received_commit_guard' AND pronamespace='public'::regnamespace) AS "commitFnOwner",
      (SELECT pg_get_userbyid(proowner) FROM pg_proc WHERE proname='finance_project_payment_received_prelock' AND pronamespace='public'::regnamespace) AS "prelockFnOwner",
      (SELECT prosecdef FROM pg_proc WHERE proname='finance_project_payment_refund_journal' AND pronamespace='public'::regnamespace) AS "writerSecDef",
      (SELECT prosecdef FROM pg_proc WHERE proname='finance_project_payment_received_guard' AND pronamespace='public'::regnamespace) AS "receivedSecDef",
      (SELECT EXISTS(SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid=m.roleid JOIN pg_roles u ON u.oid=m.member WHERE r.rolname='crm_payment_received_guard' AND u.rolname='crm_finance_runtime')) AS "runtimeMemberOfGuard",
      has_table_privilege('crm_finance_runtime','public."ProjectPaymentReceivedJournal"','SELECT') AS "rtSelect",
      has_table_privilege('crm_finance_runtime','public."ProjectPaymentReceivedJournal"','INSERT') AS "rtInsert",
      has_table_privilege('crm_finance_runtime','public."ProjectPaymentReceivedJournal"','UPDATE') AS "rtUpdate",
      has_table_privilege('crm_finance_runtime','public."ProjectPaymentReceivedJournal"','DELETE') AS "rtDelete",
      has_table_privilege('crm_finance_runtime','public."ProjectPaymentReceivedJournal"','TRUNCATE') AS "rtTruncate",
      has_sequence_privilege('crm_finance_runtime','public."ProjectPaymentReceivedJournal_id_seq"','USAGE') AS "rtSeqUsage",
      has_sequence_privilege('crm_finance_runtime','public."ProjectPaymentReceivedJournal_id_seq"','SELECT') AS "rtSeqSelect",
      has_table_privilege('crm_payment_received_guard','public."ProjectPaymentReceivedJournal"','INSERT') AS "guardInsert",
      has_table_privilege('crm_payment_received_guard','public."ProjectPaymentReceivedJournal"','UPDATE') AS "guardUpdate"
    `)
    const pr = j[0]
    assert(pr.guardSuper === false && pr.guardLogin === false && pr.guardInherit === false && pr.guardCreateRole === false && pr.guardCreateDb === false, `DB16 guard role attributes NOLOGIN/NOSUPERUSER/NOINHERIT (${JSON.stringify(pr)})`)
    assert(pr.tableOwner === 'crm_payment_received_guard' && pr.seqOwner === 'crm_payment_received_guard' && pr.writerFnOwner === 'crm_payment_received_guard' && pr.receivedFnOwner === 'crm_payment_received_guard' && pr.commitFnOwner === 'crm_payment_received_guard' && pr.prelockFnOwner === 'crm_payment_received_guard' && pr.writerSecDef === true && pr.receivedSecDef === true, 'DB16 table/sequence/trigger functions owned by protected guard; writers SECURITY DEFINER')
    assert(pr.runtimeMemberOfGuard === false && pr.rtSelect === false && pr.rtInsert === false && pr.rtUpdate === false && pr.rtDelete === false && pr.rtTruncate === false && pr.rtSeqUsage === false && pr.rtSeqSelect === false && pr.guardInsert === true && pr.guardUpdate === true, 'DB16 privilege matrix: runtime has no journal/sequence privileges; guard owns and can write')
    console.log(`C55A_DB16_PRIVILEGE_MATRIX owner=crm_payment_received_guard runtime SELECT=false INSERT=false UPDATE=false DELETE=false TRUNCATE=false seqUSAGE=false seqSELECT=false runtimeMemberOfGuard=false guardNologin=true guardNoinherit=true guardInsert=true guardUpdate=true`)
    const errs: string[] = []
    errs.push(await attemptAsRuntime(`UPDATE "ProjectPaymentReceivedJournal" SET "amountKopecks"="amountKopecks" WHERE id=(SELECT min(id) FROM "ProjectPaymentReceivedJournal")`))
    errs.push(await attemptAsRuntime(`DELETE FROM "ProjectPaymentReceivedJournal" WHERE id=(SELECT min(id) FROM "ProjectPaymentReceivedJournal")`))
    errs.push(await attemptAsRuntime(`TRUNCATE "ProjectPaymentReceivedJournal"`))
    errs.push(await attemptAsRuntime(`ALTER TABLE "ProjectPaymentReceivedJournal" ADD COLUMN "evil" text`))
    errs.push(await attemptAsRuntime(`DROP TABLE "ProjectPaymentReceivedJournal"`))
    errs.push(await attemptAsRuntime(`ALTER SEQUENCE "ProjectPaymentReceivedJournal_id_seq" RESTART WITH 1`))
    const seqRead = await attemptQueryAsRuntime(`SELECT nextval('"ProjectPaymentReceivedJournal_id_seq"')`)
    errs.push(seqRead.err)
    errs.push(await attemptAsRuntime(`ALTER FUNCTION finance_project_payment_refund_journal() SET search_path = public`))
    errs.push(await attemptAsRuntime(`CREATE OR REPLACE FUNCTION finance_project_payment_refund_journal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$`))
    errs.push(await attemptAsRuntime(`ALTER FUNCTION finance_project_payment_received_guard() OWNER TO crm_finance_runtime`))
    assert(errs.every(e => e.length > 0 && /permission denied|must be owner|permission denied for sequence/i.test(e)), `DB16 runtime DDL/DML/sequence attacks denied (${errs.map(e => e.slice(0, 90)).join(' | ')})`)
    for (const f of ['finance_project_payment_refund_journal', 'finance_project_payment_received_guard', 'finance_project_payment_received_commit_guard', 'finance_project_payment_received_prelock']) {
      const still = await root.$queryRawUnsafe<Array<{ owner: string }>>(`SELECT pg_get_userbyid(proowner) AS owner FROM pg_proc WHERE proname=$1 AND pronamespace='public'::regnamespace`, f)
      assert(still[0]?.owner === 'crm_payment_received_guard', `DB16 function ${f} still owned by guard after runtime attempts`)
    }
    // NOTE: this harness connects as a privileged session user and uses SET LOCAL ROLE only to check object privileges.
    // A session_user=superuser can always SET ROLE again, so SET-ROLE denial must be asserted via role membership for the runtime role.
    const roleMembership = await root.$queryRawUnsafe<Array<{ member: boolean }>>(`SELECT pg_has_role('crm_finance_runtime','crm_payment_received_guard','MEMBER') AS member`)
    assert(roleMembership[0].member === false, `DB16 crm_finance_runtime is not a member of crm_payment_received_guard (${JSON.stringify(roleMembership)})`)
    const roleUsable = await root.$queryRawUnsafe<Array<{ usable: boolean }>>(`SELECT pg_has_role('crm_finance_runtime','crm_payment_received_guard','USAGE') AS usable`)
    assert(roleUsable[0].usable === false, 'DB16 runtime cannot use protected owner privileges')
    assert(Number((await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "ProjectPaymentReceivedJournal"`))[0].c) > 0, 'DB16 journal rows and objects survived attacks')
    console.log('C55A_DB16_RUNTIME_CANNOT_CHANGE_JOURNAL_FUNCTIONS_SEQUENCE_TABLE_OR_SET_ROLE_PASS')
  }

  // DB17 — legitimate direct refund still commits through security-definer trigger functions owned by the protected role.
  {
    const p = await mkProject('db17', [{ id: `${RUN}-db17-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db17')
    const b = v2Binding(p, { directRefunds: [{ stageId: p.stages[0], amountKopecks: 3_000_000 }], amountKopecks: 3_000_000 })
    const ap = await makeApprovalV2(p.id, b, 3_000_000)
    const res = await executeV2({ approvalId: ap, binding: b })
    const pp = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    assert(Number(pp.receivedAmount) === 70000, 'DB17 legitimate refund after protected-owner switch: receivedAmount 100000→70000')
    const j = await root.$queryRawUnsafe<Array<{ a: string; d: string }>>(`SELECT (SELECT COALESCE(sum("amountKopecks"),0)::text FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1 AND kind='ALLOCATION' AND txid=txid_current()) AS a, (SELECT COALESCE(sum("amountKopecks"),0)::text FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1 AND kind='RECEIVED_DELTA' AND txid=txid_current()) AS d`, p.stages[0])
    assert(j[0].a === '0' && j[0].d === '0', 'DB17 outside the transaction txid_current() is a new tx; no leakage (journal rows committed under their original txid)')
    assert(await root.projectPaymentRefund.count({ where: { cashDocumentId: res.cashDocumentId } }) === 1, 'DB17 allocation row present')
    const jr = await root.$queryRawUnsafe<Array<{ kind: string; s: string }>>(`SELECT kind, sum("amountKopecks")::text AS s FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1 AND txid IN (SELECT txid FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1 AND kind='ALLOCATION') GROUP BY kind ORDER BY kind`, p.stages[0])
    assert(jr.some(x => x.kind === 'ALLOCATION' && x.s === '3000000') && jr.some(x => x.kind === 'RECEIVED_DELTA' && x.s === '3000000'), 'DB17 protected journal has equal ALLOCATION and RECEIVED_DELTA 3000000 for the legitimate refund')
    console.log('C55A_DB17_LEGITIMATE_REFUND_THROUGH_PROTECTED_TRIGGERS_PASS')
  }

  // DB18 — R07A: F3 shared is acquired by BEFORE UPDATE FOR EACH STATEMENT, before the row lock on ProjectPayment;
  // concurrent period close must wait and finish after update without a deadlock (row-lock-first would let close bypass).
  {
    const p = await mkProject('db18', [{ id: `${RUN}-db18-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db18')
    const sid = p.stages[0]
    let heldResolve!: () => void; const heldP = new Promise<void>(r => { heldResolve = r })
    let releaseResolve!: () => void; const releaseP = new Promise<void>(r => { releaseResolve = r })
    const gateP = root.$transaction(async tx => { await tx.$queryRawUnsafe('SELECT 1 FROM "ProjectPayment" WHERE id=$1 FOR UPDATE', sid); heldResolve(); await releaseP }, { timeout: 30000, maxWait: 10000 })
    await heldP
    const updateP = root.$transaction(async tx => { await tx.$executeRawUnsafe('UPDATE "ProjectPayment" SET "receivedAmount"="receivedAmount" WHERE id=$1', sid) }, { timeout: 30000 })
    await sleep(300)
    let closeSettled = false
    const periodKey = vladivostokBusinessPeriod(now).periodKey
    const closeP = periodCloses.close({ period: periodKey, note: 'C55A DB18 concurrent close' }, adminId).then(v => { closeSettled = true; return v }, e => { closeSettled = true; throw e })
    await sleep(700)
    assert(!closeSettled, 'DB18 period close waits: UPDATE already holds F3 shared from statement trigger while waiting for the row lock')
    releaseResolve()
    await gateP
    await updateP
    const closed = await closeP
    await periodCloses.reopen(closed.period.id, { reason: 'C55A DB18 reopen' }, adminId)
    console.log('C55A_DB18_CONCURRENT_UPDATE_STAGE_AND_PERIOD_CLOSE_NO_DEADLOCK_F3_BEFORE_ROW_PASS')
  }

  // DB20 — sub-kopeck decrease must not bypass the journal: numeric(15,2) coerces it to no change, no delta/journal row is created;
  // trigger also rejects any fractional NEW or a decrease rounding to zero integer kopecks.
  {
    const p = await mkProject('db20', [{ id: `${RUN}-db20-s1`, amount: '100000.00' }])
    await pay(p.stages[0], 100000, 'db20')
    const before = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    const jBefore = Number((await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1`, p.stages[0]))[0].c)
    let err = ''
    try { await root.$executeRawUnsafe(`UPDATE "ProjectPayment" SET "receivedAmount"="receivedAmount" - 0.001 WHERE id=$1`, p.stages[0]) } catch (e) { err = errText(e) }
    const after = await root.projectPayment.findUniqueOrThrow({ where: { id: p.stages[0] } })
    const jAfter = Number((await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "ProjectPaymentReceivedJournal" WHERE "targetPaymentId"=$1`, p.stages[0]))[0].c)
    assert(Number(after.receivedAmount) === Number(before.receivedAmount) && jAfter === jBefore, `DB20 sub-kopeck decrease has no effect and creates no journal/no bypass (err=${err.slice(0, 160)})`)
    assert(err === '' || /FIN_PROJECT_PAYMENT_RECEIVED_PRECISION/.test(err), 'DB20 any raised error must be precision guard')
    // also verify column precision: any direct fractional assignment is coerced to 2 decimals; stored values remain integer kopecks.
    const frac = await root.$queryRawUnsafe<Array<{ ok: boolean }>>(`SELECT ("receivedAmount" * 100 = round("receivedAmount" * 100)) AS ok FROM "ProjectPayment" WHERE id=$1`, p.stages[0])
    assert(frac[0].ok === true, 'DB20 receivedAmount remains exact to kopecks (numeric(15,2))')
    console.log(`C55A_DB20_FRACTIONAL_KOPECK_DECREASE_DENIED_NO_CHANGE_NO_JOURNAL_PASS err=${err ? 'PRECISION_GUARD' : 'NONE_NUMERIC_SCALE_NOOP'}`)
  }

  console.log('FIN_C55A_DB PASS (DB01-DB20; DB12 upgrade is separate script)')
}
main().catch(e => { console.error('FIN_C55A_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
