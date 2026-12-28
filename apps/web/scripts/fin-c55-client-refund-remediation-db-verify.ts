/** FIN-C.5.5.3 remediation C553-R01..R04 — RT01..RT07 realPG negative matrix on fresh migration113 DB. */
import { randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'
import { financeCredits, CLIENT_REFUND_CATEGORY_NAME } from '@/lib/db/finance-credits'
import { projectPayments } from '@/lib/db/project-payments'
import { receivablePositions } from '@/lib/db/receivable-positions'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55RR_RUN_ID || `c55rr-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
const REFUND_DESC = 'C55R remediation refund'
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55RR_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
async function waitUntil(fn: () => Promise<boolean>, timeoutMs: number, label: string) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) { if (await fn()) return; await sleep(40) }
  throw new Error(`C55RR_TIMEOUT: ${label}`)
}
let seq = 0
function key(tag: string) { seq++; return `${RUN}-${tag}-${seq}-idem-key` }
const ACCOUNT_DEFAULT = '40702810000000000001'

async function mkProject(tag: string) {
  const id = `${RUN}-${tag}`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: `C55R ${tag}`, bankName: 'C55 Bank', bankAccount: ACCOUNT_DEFAULT, bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C55RR-${id}`.slice(0, 120), contactId, title: id, amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C55RR-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  return { id, contactId, contractId, stageId }
}
async function receipt(projectId: string, stageId: string, amount: number, tag: string) {
  return projectPayments.recordPayment(stageId, { amount, paymentMethod: 'bank', idempotencyKey: key(`rcpt-${tag}`), description: `C55R receipt ${tag}` }, adminId)
}
async function creditOf(projectId: string) { return root.financeCredit.findFirstOrThrow({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' } }) }
async function requestRefund(creditId: string, amount: number, description = REFUND_DESC) {
  return requestClientRefundApproval({ creditId, amount, description }, adminId)
}
async function approveRefund(creditId: string, amount: number, description = REFUND_DESC) {
  const req = await requestRefund(creditId, amount, description)
  await decideFinancialApproval(req.id, 'approved', dirId)
  return req
}
async function refund(creditId: string, amount: number, approvalId: string, k: string, description = REFUND_DESC, actorId = adminId) {
  return financeCredits.refundClientCredit(creditId, { amount, idempotencyKey: k, approvalId, description }, actorId)
}
async function capture(projectId: string, approvalId: string) {
  const creditIds = (await root.financeCredit.findMany({ where: { projectId }, select: { id: true } })).map(c => c.id)
  const [tx, docs, movements, commands, credit, approval] = await Promise.all([
    root.transaction.count({ where: { projectId } }),
    root.financeCashDocument.count({ where: { projectId } }),
    root.financeCreditMovement.count({ where: { creditId: { in: creditIds } } }),
    root.financialCommand.count({ where: { projectId, commandType: 'CLIENT_REFUND' } }),
    root.financeCredit.findFirst({ where: { projectId, kind: 'CLIENT_OVERPAYMENT' } }),
    root.approvalRequest.findUniqueOrThrow({ where: { id: approvalId } }),
  ])
  return {
    tx, docs, movements, commands,
    creditRemaining: credit?.remainingKopecks.toString() ?? null, creditStatus: credit?.status ?? null,
    approvalStatus: approval.status, approvalConsumedAt: approval.consumedAt ? approval.consumedAt.toISOString() : null,
    approvalConsumedBy: approval.consumedBy ?? null, approvalConsumedCommandKey: approval.consumedCommandKey ?? null,
  }
}
function same(a: unknown, b: unknown) { return JSON.stringify(a) === JSON.stringify(b) }

async function forgeRawRefund(o: {
  projectId: string; creditId: string; approvalId: string; categoryId: string; amountKopecks: number
  txDescription: string; wrong?: 'transactionId' | 'cashDocumentId' | 'movementId' | 'resultId'
}) {
  const ts = new Date(), period = vladivostokBusinessPeriod(ts)
  const commandKey = `client-refund:${o.creditId}:${key('forge')}`, txId = randomUUID(), docId = randomUUID(), mvId = randomUUID()
  await root.$transaction(async tx => {
    const credit = await tx.financeCredit.findUniqueOrThrow({ where: { id: o.creditId } })
    await tx.financialCommand.create({ data: { idempotencyKey: commandKey, commandType: 'CLIENT_REFUND', actorId: adminId, scopeKind: 'PROJECT', scopeId: o.projectId, projectId: o.projectId, requestHash: 'f'.repeat(64) } })
    await tx.transaction.create({ data: { id: txId, projectId: o.projectId, counterpartyId: null, categoryId: o.categoryId, createdBy: adminId, date: ts, amount: o.amountKopecks / 100, type: 'expense', status: 'confirmed', source: 'client_refund', externalId: commandKey, description: o.txDescription, updatedAt: ts } })
    await tx.financeCashDocument.create({ data: { id: docId, transactionId: txId, kind: 'CLIENT_REFUND', projectId: o.projectId, counterpartyId: null, amountKopecks: BigInt(o.amountKopecks), currency: 'RUB', businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: adminId } })
    await tx.financeCreditMovement.create({ data: { id: mvId, creditId: o.creditId, kind: 'REFUND', amountKopecks: BigInt(o.amountKopecks), cashDocumentId: docId, businessDate: period.businessDate, periodKey: period.periodKey, commandKey, createdBy: adminId } })
    const rem = credit.remainingKopecks - BigInt(o.amountKopecks)
    await tx.financeCredit.update({ where: { id: o.creditId }, data: { remainingKopecks: rem, status: rem === 0n ? 'CLOSED' : 'PARTIAL', updatedAt: ts } })
    await tx.approvalRequest.update({ where: { id: o.approvalId }, data: { status: 'consumed', consumedAt: ts, consumedBy: adminId, consumedCommandKey: commandKey } })
    const result: any = { transactionId: txId, cashDocumentId: docId, movementId: mvId, creditId: o.creditId, amountKopecks: o.amountKopecks, creditRemainingKopecks: rem.toString(), approvalId: o.approvalId }
    if (o.wrong === 'transactionId') result.transactionId = randomUUID()
    if (o.wrong === 'cashDocumentId') result.cashDocumentId = randomUUID()
    if (o.wrong === 'movementId') result.movementId = randomUUID()
    await tx.financialCommand.update({ where: { idempotencyKey: commandKey }, data: { status: 'POSTED', completedAt: ts, resultKind: 'CLIENT_REFUND', resultId: o.wrong === 'resultId' ? randomUUID() : mvId, resultJson: result } })
  }, { timeout: 20000 })
}

async function main() {
  console.log(`FIN_C55RR START ${RUN}`)
  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55RR ${code}`, updatedAt: now } })
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C55RR ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await root.category.create({ data: { id: `${RUN}-income-cat`, name: 'C55RR income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-foreign-expense`, name: 'C55RR foreign expense', type: 'expense', isActive: true, order: 0, updatedAt: now } })
  const dedicated = await root.category.findFirstOrThrow({ where: { name: CLIENT_REFUND_CATEGORY_NAME, type: 'expense', isActive: true } })
  console.log(`C55RR_DEDICATED_CATEGORY_PRESENT id=${dedicated.id}`)

  // RT04 — dedicated refund category missing: request and execution refuse clearly, no partial records; restore -> execution passes.
  {
    const p = await mkProject('rt04'); await receipt(p.id, p.stageId, 120000, 'rt04')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const before = await capture(p.id, req.id)
    await root.category.update({ where: { id: dedicated.id }, data: { isActive: false, updatedAt: now } })
    const eReq = await caught(() => requestRefund(credit.id, 1000))
    assert(eReq.includes('Возврат клиенту'), `RT04 approval request refused with clear category message (${eReq})`)
    const eRef = await caught(() => refund(credit.id, 5000, req.id, key('rt04')))
    assert(eRef.includes('Возврат клиенту'), `RT04 refund refused with clear category message (${eRef})`)
    assert(same(before, await capture(p.id, req.id)), 'RT04 missing category rollback: no partial rows')
    await root.category.update({ where: { id: dedicated.id }, data: { isActive: true, updatedAt: now } })
    const ok = await refund(credit.id, 5000, req.id, key('rt04-ok'))
    assert(ok.replay === false && ok.creditRemainingKopecks === '1500000', 'RT04 after restoring category same approval executes')
    console.log('C55R_RT04_CATEGORY_MISSING_REFUSED_FULL_ROLLBACK_PASS')
  }

  // RT01 — Contact edit commits first while refund waits on the Contact row lock -> refund denied, nothing changed.
  {
    const p = await mkProject('rt01'); await receipt(p.id, p.stageId, 120000, 'rt01')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const before = await capture(p.id, req.id)
    const gate = new PrismaClient()
    let updatedResolve!: () => void; const updated = new Promise<void>(r => { updatedResolve = r })
    let releaseResolve!: () => void; const held = new Promise<void>(r => { releaseResolve = r })
    const gateTx = gate.$transaction(async tx => { await tx.contact.update({ where: { id: p.contactId }, data: { bankAccount: '40702810000000009999' } }); updatedResolve(); await held }, { timeout: 20000 })
    await updated
    let settled = false
    const resP = refund(credit.id, 5000, req.id, key('rt01')).then(v => { settled = true; return { ok: v } }, e => { settled = true; return { err: e } })
    await sleep(700)
    assert(!settled, 'RT01 refund must wait on Contact row lock held by uncommitted contact edit')
    releaseResolve(); await gateTx
    const res = await resP
    assert(!('ok' in res) && /изменились/.test(errText(res.err)), `RT01 refund denied after contact edit commits first (${errText((res as any).err)})`)
    const after = await capture(p.id, req.id)
    assert(same(before, after), 'RT01 denied refund changed nothing')
    await gate.$disconnect(); await root.contact.update({ where: { id: p.contactId }, data: { bankAccount: ACCOUNT_DEFAULT } })
    console.log('C55R_RT01_CONTACT_EDIT_FIRST_REFUND_DENIED_PASS')
  }

  // RT01b — changing Project.contactId invalidates the approved recipient snapshot.
  {
    const p = await mkProject('rt01b'); await receipt(p.id, p.stageId, 120000, 'rt01b')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const before = await capture(p.id, req.id)
    const otherContactId = `${RUN}-other-contact`
    await root.contact.create({ data: { id: otherContactId, type: 'company', companyName: 'C55R other recipient', bankAccount: '40702810000000007777', updatedAt: now } })
    await root.project.update({ where: { id: p.id }, data: { contactId: otherContactId } })
    const err = await caught(() => refund(credit.id, 5000, req.id, key('rt01b')))
    assert(err.length > 0, 'RT01b refund denied after project contact change')
    assert(same(before, await capture(p.id, req.id)), 'RT01b project contact change denial changed nothing')
    console.log('C55R_RT01B_PROJECT_CONTACT_CHANGE_INVALIDATES_APPROVAL_PASS')
  }

  // RT02 — refund locks Contact and proceeds first; concurrent Contact edit waits for its commit, then applies.
  {
    const p = await mkProject('rt02'); await receipt(p.id, p.stageId, 120000, 'rt02')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const gate = new PrismaClient()
    let lockedResolve!: () => void; const locked = new Promise<void>(r => { lockedResolve = r })
    let releaseResolve!: () => void; const held = new Promise<void>(r => { releaseResolve = r })
    const gateTx = gate.$transaction(async tx => { await tx.$executeRawUnsafe('LOCK TABLE "ApprovalRequest" IN ACCESS EXCLUSIVE MODE'); lockedResolve(); await held }, { timeout: 30000 })
    await locked
    let refundSettled = false, contactSettled = false
    const refundP = refund(credit.id, 5000, req.id, key('rt02')).then(v => { refundSettled = true; return { ok: v } }, e => { refundSettled = true; return { err: e } })
    await waitUntil(async () => {
      const rows = await root.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = to_regclass('"ApprovalRequest"')`)
      return (rows[0]?.n ?? 0) > 0
    }, 8000, 'RT02 refund waiting on ApprovalRequest lock after locking Contact')
    const contactP = root.contact.update({ where: { id: p.contactId }, data: { bankAccount: '40702810000000007777' } }).then(v => { contactSettled = true; return { ok: v } }, e => { contactSettled = true; return { err: e } })
    await sleep(700)
    assert(!contactSettled, 'RT02 Contact edit must wait for the refund Contact row lock')
    assert(!refundSettled, 'RT02 refund still in flight before gate release')
    releaseResolve(); await gateTx
    const rr = await refundP
    assert('ok' in rr && rr.ok.creditRemainingKopecks === '1500000', `RT02 refund committed first (${errText((rr as any).err)})`)
    const cr = await contactP
    assert('ok' in cr && (await root.contact.findUniqueOrThrow({ where: { id: p.contactId } })).bankAccount === '40702810000000007777', 'RT02 contact edit applied after refund commit')
    assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: req.id } })).status === 'consumed', 'RT02 approval consumed')
    await gate.$disconnect()
    console.log('C55R_RT02_REFUND_FIRST_CONTACT_EDIT_WAITS_THEN_CHANGES_PASS')
  }

  // RT03 — report concurrently with an uncommitted refund returns one consistent (pre-refund) snapshot; post report is complete.
  {
    const p = await mkProject('rt03'); await receipt(p.id, p.stageId, 120000, 'rt03')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const gate = new PrismaClient()
    let lockedResolve!: () => void; const locked = new Promise<void>(r => { lockedResolve = r })
    let releaseResolve!: () => void; const held = new Promise<void>(r => { releaseResolve = r })
    const gateTx = gate.$transaction(async tx => { await tx.$executeRawUnsafe('LOCK TABLE "ApprovalRequest" IN ACCESS EXCLUSIVE MODE'); lockedResolve(); await held }, { timeout: 30000 })
    await locked
    const refundP = refund(credit.id, 5000, req.id, key('rt03')).then(v => ({ ok: v }), e => ({ err: e }))
    await waitUntil(async () => {
      const rows = await root.$queryRawUnsafe<Array<{ n: number }>>(`SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = to_regclass('"ApprovalRequest"')`)
      return (rows[0]?.n ?? 0) > 0
    }, 8000, 'RT03 refund paused after writing rows before ApprovalRequest update')
    const mid = await receivablePositions.getProjectPosition(p.id)
    assert(!!mid && mid.grossClientReceiptsKopecks === '12000000' && mid.clientRefundsKopecks === '0' && mid.netClientReceiptsKopecks === '12000000' && mid.receivedKopecks === '12000000' && mid.overpaymentKopecks === '2000000' && mid.receivableKopecks === '0', `RT03 report while refund uncommitted = pre-state single snapshot (${JSON.stringify(mid && { gross: mid.grossClientReceiptsKopecks, refunds: mid.clientRefundsKopecks, net: mid.netClientReceiptsKopecks, received: mid.receivedKopecks })})`)
    releaseResolve(); await gateTx
    const rr = await refundP; assert('ok' in rr, `RT03 refund completes after gate release (${errText((rr as any).err)})`)
    const post = await receivablePositions.getProjectPosition(p.id)
    assert(!!post && post.grossClientReceiptsKopecks === '12000000' && post.clientRefundsKopecks === '500000' && post.netClientReceiptsKopecks === '11500000' && post.receivedKopecks === '11500000' && post.overpaymentKopecks === '1500000' && post.receivableKopecks === '0', 'RT03 report after refund = full post-state')
    await gate.$disconnect()
    console.log('C55R_RT03_REPORT_CONCURRENT_WITH_REFUND_SINGLE_SNAPSHOT_PASS')
  }

  // RT03b — uncontrolled concurrent reads during a refund: every report must equal either before or after state.
  {
    const p = await mkProject('rt03b'); await receipt(p.id, p.stageId, 120000, 'rt03b')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const refundP = refund(credit.id, 5000, req.id, key('rt03b')).then(v => ({ ok: v }), e => ({ err: e }))
    const reads = await Promise.all(Array.from({ length: 24 }, (_, i) => (async () => { if (i % 4 !== 0) await sleep(i * 2); return receivablePositions.getProjectPosition(p.id) })()))
    const rr = await refundP
    assert('ok' in rr, 'RT03b refund ok')
    let seenBefore = 0, seenAfter = 0
    for (const pos of reads) {
      assert(!!pos && pos.grossClientReceiptsKopecks === '12000000', 'RT03b gross constant')
      const net = String(BigInt(pos.grossClientReceiptsKopecks) - BigInt(pos.clientRefundsKopecks))
      assert(pos.netClientReceiptsKopecks === net && pos.receivedKopecks === net, 'RT03b net identity inside every snapshot')
      if (pos.clientRefundsKopecks === '0') { assert(net === '12000000' && pos.overpaymentKopecks === '2000000', 'RT03b before snapshot exact'); seenBefore++ }
      else { assert(pos.clientRefundsKopecks === '500000' && net === '11500000' && pos.overpaymentKopecks === '1500000', 'RT03b after snapshot exact'); seenAfter++ }
    }
    console.log(`C55R_RT03B_UNCONTROLLED_CONCURRENT_REPORTS_CONSISTENT_PASS reads=24 before=${seenBefore} after=${seenAfter}`)
  }

  // RT05 — foreign expense category (order 0) is never used; the dedicated category is assigned.
  {
    const p = await mkProject('rt05'); await receipt(p.id, p.stageId, 120000, 'rt05')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const generic = await root.category.findFirstOrThrow({ where: { name: 'C55RR foreign expense', type: 'expense' } })
    const res = await refund(credit.id, 5000, req.id, key('rt05'))
    const tx = await root.transaction.findUniqueOrThrow({ where: { id: res.transactionId } })
    assert(tx.categoryId === dedicated.id && tx.categoryId !== generic.id, 'RT05 Transaction uses dedicated client-refund category, not foreign expense')
    console.log('C55R_RT05_DEDICATED_CLIENT_REFUND_CATEGORY_USED_FOREIGN_NOT_USED_PASS')
  }

  // RT06 — unsafe integer kopeck amount denied before any rows at approval request and execution.
  {
    const p = await mkProject('rt06'); await receipt(p.id, p.stageId, 120000, 'rt06')
    const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
    const before = await capture(p.id, req.id)
    const huge = (Number.MAX_SAFE_INTEGER + 1) / 100
    const eReq = await caught(() => requestRefund(credit.id, huge))
    assert(eReq.includes('Некорректная сумма'), `RT06 request unsafe amount denied (${eReq})`)
    const eRef = await caught(() => refund(credit.id, huge, req.id, key('rt06')))
    assert(eRef.includes('Некорректная сумма'), `RT06 refund unsafe amount denied (${eRef})`)
    assert(same(before, await capture(p.id, req.id)), 'RT06 unsafe amount created no rows')
    console.log('C55R_RT06_UNSAFE_KOPECK_AMOUNT_DENIED_PASS')
  }

  // RT07 — direct DML (bypassing service) with changed description / substituted result identifiers / wrong category is denied by deferred commit guard.
  {
    const cases: Array<{ label: string; wrong?: 'transactionId' | 'cashDocumentId' | 'movementId' | 'resultId'; badDescription?: boolean; crossCategory?: boolean; marker: string }> = [
      { label: 'description', badDescription: true, marker: 'C55R_RT07_DIRECT_DML_CHANGED_DESCRIPTION_DENIED_PASS' },
      { label: 'transactionId', wrong: 'transactionId', marker: 'C55R_RT07_DIRECT_DML_WRONG_RESULT_TRANSACTION_ID_DENIED_PASS' },
      { label: 'resultId', wrong: 'resultId', marker: 'C55R_RT07_DIRECT_DML_WRONG_RESULT_ID_DENIED_PASS' },
      { label: 'category', crossCategory: true, marker: 'C55R_RT07_DIRECT_DML_FOREIGN_CATEGORY_DENIED_PASS' },
    ]
    const generic = await root.category.findFirstOrThrow({ where: { name: 'C55RR foreign expense', type: 'expense' } })
    for (const c of cases) {
      const p = await mkProject(`rt07-${c.label}`); await receipt(p.id, p.stageId, 120000, `rt07-${c.label}`)
      const credit = await creditOf(p.id); const req = await approveRefund(credit.id, 5000)
      const before = await capture(p.id, req.id)
      let err = ''
      try {
        await forgeRawRefund({
          projectId: p.id, creditId: credit.id, approvalId: req.id,
          categoryId: c.crossCategory ? generic.id : dedicated.id, amountKopecks: 500_000,
          txDescription: c.badDescription ? `${REFUND_DESC} FORGED` : REFUND_DESC, wrong: c.wrong,
        })
      } catch (e) { err = errText(e) }
      assert(err.includes('APPROVAL_BINDING_MISMATCH'), `RT07 ${c.label}: DB commit guard denied with APPROVAL_BINDING_MISMATCH (got ${err.slice(0, 250)})`)
      assert(same(before, await capture(p.id, req.id)), `RT07 ${c.label}: whole forged transaction rolled back`)
      console.log(c.marker)
    }
  }

  console.log('FIN_C55RR_DB PASS')
}
main().catch(e => { console.error('FIN_C55RR_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
