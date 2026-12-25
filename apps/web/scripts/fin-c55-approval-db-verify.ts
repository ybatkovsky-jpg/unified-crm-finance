/** FIN-C.5.5.2 approval binding, transition, single-use and DB guards on disposable PostgreSQL. */
import { PrismaClient } from '@prisma/client'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { disconnectPrisma } from '@/lib/db/prisma'
import { vladivostokBusinessPeriod } from '@/lib/finance/business-date'
import {
  approvalBindingFingerprint, decideFinancialApproval, requestSupplierAdvanceApproval, revokeFinancialApproval, supplierAdvanceBinding,
} from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C55_RUN_ID || `c55-${Date.now()}`
const now = new Date()
const adminId = `${RUN}-admin`, dir1Id = `${RUN}-director1`, dir2Id = `${RUN}-director2`, accId = `${RUN}-accountant`, storeId = `${RUN}-storekeeper`
const ROLES = ['admin', 'director', 'accountant', 'storekeeper'] as const
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C55_DB_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }

async function mkProject(tag: string) {
  const id = `${RUN}-${tag}`
  await root.project.create({ data: { id, externalNumber: `C55-${id}`, name: `C55 ${tag}`, managerId: accId, updatedAt: now } })
  return id
}
async function mkSupplier(tag: string) {
  const id = `${RUN}-${tag}`
  await root.counterparty.create({ data: { id, name: `C55 ${tag}`, type: 'supplier', updatedAt: now } })
  return id
}
async function requestApproval(projectId: string, counterpartyId: string, amount: number, description: string, requester = accId) {
  return requestSupplierAdvanceApproval({ projectId, counterpartyId, amount, description }, requester)
}
async function approvedApproval(projectId: string, counterpartyId: string, amount: number, description: string, requester = accId, decider = dir1Id) {
  const req = await requestApproval(projectId, counterpartyId, amount, description, requester)
  await decideFinancialApproval(req.id, 'approved', decider)
  return req
}
let keySeq = 0
function key(tag: string) { keySeq++; return `${RUN}-${tag}-${keySeq}` }
async function advance(projectId: string, counterpartyId: string, amount: number, approvalId: string, description: string, actorId = adminId) {
  return financeSupplierCredits.createAdvance({ projectId, counterpartyId, amount, idempotencyKey: key('adv'), approvalId, description }, actorId)
}
async function txCount(projectId: string) { return root.transaction.count({ where: { projectId } }) }

async function main() {
  console.log(`FIN_C55_APPROVAL_DB START ${RUN}`)
  for (const code of ROLES) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C55 ${code}`, updatedAt: now } })
  const mkUser = async (id: string, role: string) => {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: id, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  await mkUser(adminId, 'admin'); await mkUser(dir1Id, 'director'); await mkUser(dir2Id, 'director'); await mkUser(accId, 'accountant'); await mkUser(storeId, 'storekeeper')
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C55 expense', type: 'expense', isActive: true, updatedAt: now } })
  const supplierA = await mkSupplier('supplierA'), supplierB = await mkSupplier('supplierB')
  const projA = await mkProject('pA'), projB = await mkProject('pB')

  // A01 — create pending approval, exact binding/fingerprint, validation and role denial.
  const a1 = await requestApproval(projA, supplierA, 50000, 'C55 A01 advance')
  assert(a1.status === 'pending' && a1.type === 'supplier_advance' && a1.entityId === projA && a1.projectId === projA && a1.counterpartyId === supplierA && a1.requestedBy === accId, 'A01 pending approval binding ids')
  const expectedA1 = approvalBindingFingerprint(supplierAdvanceBinding({
    projectId: projA, counterpartyId: supplierA, amountKopecks: 5_000_000, paymentRevision: 0, description: 'C55 A01 advance',
    supplier: { name: 'C55 supplierA', inn: null, kpp: null, bankName: null, bankAccount: null, korAccount: null, bik: null },
  }))
  assert(Math.round(Number(a1.amount) * 100) === 5_000_000 && a1.paymentFingerprint === expectedA1 && (a1.binding as any).kind === 'supplier_advance' && (a1.binding as any).amountKopecks === 5_000_000 && (a1.binding as any).paymentRevision === 0 && (a1.binding as any).description === 'C55 A01 advance' && (a1.binding as any).supplier?.name === 'C55 supplierA' && (a1.binding as any).supplier?.bankAccount === null, 'A01 binding/fingerprint exact with supplier requisites snapshot')
  let err = await caught(() => requestApproval(projA, supplierA, 50000, 'x', storeId))
  assert(err.length > 0, 'A01 storekeeper cannot request')
  err = await caught(() => requestApproval(projA, supplierA, 0, 'x'))
  assert(err.length > 0, 'A01 zero amount rejected')
  err = await caught(() => requestApproval(projA, supplierA, 1.005, 'x'))
  assert(err.length > 0, 'A01 sub-kopeck precision rejected')
  err = await caught(() => requestApproval(`${RUN}-missing`, supplierA, 100, 'x'))
  assert(err.length > 0, 'A01 missing project rejected')
  console.log('C55_A01_APPROVAL_CREATE_BINDING_FINGERPRINT_AND_INITIATOR_DENIALS_PASS')

  // A02 — director-only decision, self-approval ban, no second decision.
  const a2 = await requestApproval(projA, supplierA, 1000, 'C55 A02 advance')
  err = await caught(() => decideFinancialApproval(a2.id, 'approved', accId))
  assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a2.id } })).status === 'pending', 'A02 accountant cannot approve')
  err = await caught(() => decideFinancialApproval(a2.id, 'approved', adminId))
  assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a2.id } })).status === 'pending', 'A02 admin without director cannot approve')
  const selfReq = await requestApproval(projA, supplierA, 1000, 'C55 A02 self', dir1Id)
  err = await caught(() => decideFinancialApproval(selfReq.id, 'approved', dir1Id))
  assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: selfReq.id } })).status === 'pending', 'A02 self-approval denied')
  const decided = await decideFinancialApproval(a2.id, 'approved', dir1Id)
  assert(decided.status === 'approved' && decided.decidedBy === dir1Id && decided.decidedAt !== null, 'A02 director approved')
  err = await caught(() => decideFinancialApproval(a2.id, 'approved', dir2Id))
  assert(err.length > 0, 'A02 second decision denied')
  console.log('C55_A02_DIRECTOR_ONLY_SELF_APPROVAL_BANNED_AND_SINGLE_DECISION_PASS')

  // A03 — executor cannot be the approver; decider must still be an active director at posting.
  const a3 = await approvedApproval(projA, supplierA, 2000, 'C55 A03 advance')
  const beforeA3 = await txCount(projA)
  err = await caught(() => advance(projA, supplierA, 2000, a3.id, 'C55 A03 advance', dir1Id))
  assert(err.length > 0 && await txCount(projA) === beforeA3 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a3.id } })).consumedAt === null, 'A03 executor==approver denied without rows')
  // Director identity stays, but loses the director role before the execution attempt.
  await root.userRole.deleteMany({ where: { userId: dir1Id } })
  err = await caught(() => advance(projA, supplierA, 2000, a3.id, 'C55 A03 advance', adminId))
  assert(err.length > 0 && await txCount(projA) === beforeA3 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a3.id } })).status === 'approved', 'A03 revoked decider role blocks fresh execution')
  await root.userRole.create({ data: { userId: dir1Id, roleId: `${RUN}-role-director` } })
  const okA3 = await advance(projA, supplierA, 2000, a3.id, 'C55 A03 advance', adminId)
  assert(okA3.creditId && await txCount(projA) === beforeA3 + 1, 'A03 restored director role allows posting')
  console.log('C55_A03_EXECUTOR_SEPARATION_AND_FRESH_DECIDER_ROLE_PASS')

  // A04 — actual operation must match the approved binding (amount, description, project, counterparty).
  const a4 = await approvedApproval(projA, supplierA, 3000, 'C55 A04 advance')
  const beforeA4 = await txCount(projA)
  err = await caught(() => advance(projA, supplierA, 2900, a4.id, 'C55 A04 advance'))
  assert(err.length > 0 && await txCount(projA) === beforeA4, 'A04 amount mismatch denied')
  err = await caught(() => advance(projA, supplierA, 3000, a4.id, 'C55 A04 changed'))
  assert(err.length > 0 && await txCount(projA) === beforeA4, 'A04 description mismatch denied')
  err = await caught(() => advance(projA, supplierB, 3000, a4.id, 'C55 A04 advance'))
  assert(err.length > 0 && await txCount(projA) === beforeA4, 'A04 counterparty mismatch denied')
  err = await caught(() => advance(projB, supplierA, 3000, a4.id, 'C55 A04 advance'))
  assert(err.length > 0 && await txCount(projB) === 0, 'A04 project mismatch denied')
  assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: a4.id } })).consumedAt === null, 'A04 approval not consumed after mismatches')
  const okA4 = await advance(projA, supplierA, 3000, a4.id, 'C55 A04 advance')
  assert(okA4.creditId && await txCount(projA) === beforeA4 + 1, 'A04 exact binding executes')
  console.log('C55_A04_ACTUAL_OPERATION_MATCHES_APPROVED_BINDING_PASS')

  // A05 — supplier requisites revision invalidates approval (even if changed back).
  const a5 = await approvedApproval(projA, supplierA, 4000, 'C55 A05 advance')
  const beforeA5 = await txCount(projA)
  await root.counterparty.update({ where: { id: supplierA }, data: { name: 'C55 supplierA renamed' } })
  err = await caught(() => advance(projA, supplierA, 4000, a5.id, 'C55 A05 advance'))
  assert(err.length > 0 && await txCount(projA) === beforeA5 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a5.id } })).consumedAt === null, 'A05 requisites revision invalidates approval')
  await root.counterparty.update({ where: { id: supplierA }, data: { name: 'C55 supplierA' } })
  err = await caught(() => advance(projA, supplierA, 4000, a5.id, 'C55 A05 advance'))
  assert(err.length > 0 && await txCount(projA) === beforeA5, 'A05 change back does not restore approval')
  const cp = await root.counterparty.findUniqueOrThrow({ where: { id: supplierA } })
  assert(cp.paymentRevision === 2, `A05 paymentRevision incremented twice (got ${cp.paymentRevision})`)
  const a5New = await approvedApproval(projA, supplierA, 4000, 'C55 A05 advance')
  assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: a5New.id } })).binding && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a5New.id } })).paymentFingerprint !== a5.paymentFingerprint, 'A05 new approval binds new revision')
  console.log('C55_A05_REQUISITES_REVISION_INVALIDATES_APPROVAL_AND_NEW_ONE_REQUIRED_PASS')

  // A06 — single-use: second command with the same approval denied; concurrent reuse yields one winner.
  const a6 = await approvedApproval(projA, supplierA, 5000, 'C55 A06 advance')
  const beforeA6 = await txCount(projA)
  const firstA6 = await advance(projA, supplierA, 5000, a6.id, 'C55 A06 advance')
  err = await caught(() => advance(projA, supplierA, 5000, a6.id, 'C55 A06 advance'))
  assert(err.length > 0 && await txCount(projA) === beforeA6 + 1, 'A06 second command with used approval denied')
  const a6tx = await root.transaction.findUniqueOrThrow({ where: { id: firstA6.transactionId } })
  assert((await root.approvalRequest.findUniqueOrThrow({ where: { id: a6.id } })).consumedCommandKey === a6tx.externalId, 'A06 consumedCommandKey equals command key')
  const a6b = await approvedApproval(projA, supplierA, 6000, 'C55 A06 concurrent')
  const beforeA6b = await txCount(projA)
  const [r1, r2] = await Promise.allSettled([
    advance(projA, supplierA, 6000, a6b.id, 'C55 A06 concurrent'),
    advance(projA, supplierA, 6000, a6b.id, 'C55 A06 concurrent'),
  ])
  const wins = [r1, r2].filter(r => r.status === 'fulfilled').length
  assert(wins === 1 && await txCount(projA) === beforeA6b + 1, 'A06 concurrent same-approval commands: exactly one winner')
  console.log('C55_A06_SINGLE_USE_APPROVAL_REUSE_DENIED_CONCURRENT_ONE_WINNER_PASS')

  // A07 — revoke/reject and terminal statuses.
  const a7 = await requestApproval(projA, supplierA, 7000, 'C55 A07 advance')
  err = await caught(() => revokeFinancialApproval(a7.id, storeId, 'no rights'))
  assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a7.id } })).status === 'pending', 'A07 unrelated non-director cannot revoke')
  const revokedPending = await revokeFinancialApproval(a7.id, accId, 'initiator cancels pending')
  assert(revokedPending.status === 'revoked', 'A07 initiator cancels pending')
  err = await caught(() => decideFinancialApproval(a7.id, 'approved', dir1Id))
  assert(err.length > 0, 'A07 revoked cannot be approved')
  err = await caught(() => advance(projA, supplierA, 7000, a7.id, 'C55 A07 advance'))
  assert(err.length > 0, 'A07 revoked approval cannot post')
  const a7b = await approvedApproval(projA, supplierA, 7100, 'C55 A07 approved then revoked')
  err = await caught(() => revokeFinancialApproval(a7b.id, accId, 'initiator cannot revoke approved'))
  assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: a7b.id } })).status === 'approved', 'A07 initiator cannot revoke approved')
  const revokedApproved = await revokeFinancialApproval(a7b.id, dir1Id, 'director revoke')
  assert(revokedApproved.status === 'revoked' && revokedApproved.decidedBy === dir1Id, 'A07 director revokes approved; approver identity preserved')
  err = await caught(() => advance(projA, supplierA, 7100, a7b.id, 'C55 A07 approved then revoked'))
  assert(err.length > 0, 'A07 revoked approved approval cannot post')
  console.log('C55_A07_REVOKE_REJECT_AND_TERMINAL_STATUSES_PASS')

  // A08 — replay returns saved ids without second consume; changed replay payload/actor rejected.
  const a8 = await approvedApproval(projA, supplierA, 8000, 'C55 A08 advance')
  const beforeA8 = await txCount(projA)
  const a8key = key('a08')
  const a8res = await financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 8000, idempotencyKey: a8key, approvalId: a8.id, description: 'C55 A08 advance' }, adminId)
  const a8replay = await financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 8000, idempotencyKey: a8key, approvalId: a8.id, description: 'C55 A08 advance' }, adminId)
  assert(a8replay.replay === true && a8replay.transactionId === a8res.transactionId && a8replay.creditId === a8res.creditId && await txCount(projA) === beforeA8 + 1, 'A08 replay saved ids no duplicate')
  err = await caught(() => financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 8000, idempotencyKey: a8key, approvalId: a8.id, description: 'C55 A08 changed' }, adminId))
  assert(err.length > 0 && await txCount(projA) === beforeA8 + 1, 'A08 changed replay payload rejected')
  err = await caught(() => financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 8000, idempotencyKey: a8key, approvalId: a8.id, description: 'C55 A08 advance' }, accId))
  assert(err.length > 0 && await txCount(projA) === beforeA8 + 1, 'A08 replay by different actor rejected')
  console.log('C55_A08_REPLAY_SAVED_IDS_NO_SECOND_CONSUME_CHANGED_AND_ACTOR_DENIED_PASS')

  // A09 — legacy payment approvals keep C5.4 semantics (untouched).
  const legacy = await root.approvalRequest.create({ data: { id: `${RUN}-legacy-payment`, type: 'payment', entityId: `${RUN}-legacy-invoice`, status: 'approved', amount: '100.00', paymentFingerprint: 'legacy-fp', requestedBy: accId, decidedBy: accId, decidedAt: now } })
  assert(legacy.status === 'approved' && legacy.projectId === null && legacy.binding === null && legacy.consumedAt === null, 'A09 legacy payment approval unchanged')
  console.log('C55_A09_LEGACY_PAYMENT_APPROVAL_SEMANTICS_UNCHANGED_PASS')

  // B01 — mandatory approvalId; foreign/pending/rejected/revoked/consumed approval denied before rows.
  const beforeB01 = await txCount(projA)
  err = await caught(() => financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 100, idempotencyKey: key('b01'), approvalId: '', description: 'C55 B01' }, adminId))
  assert(err.length > 0 && await txCount(projA) === beforeB01, 'B01 empty approvalId denied')
  err = await caught(() => advance(projA, supplierA, 100, `${RUN}-missing-approval`, 'C55 B01'))
  assert(err.length > 0 && await txCount(projA) === beforeB01, 'B01 unknown approvalId denied')
  const b01pending = await requestApproval(projA, supplierA, 100, 'C55 B01 pending')
  err = await caught(() => advance(projA, supplierA, 100, b01pending.id, 'C55 B01 pending'))
  assert(err.length > 0 && await txCount(projA) === beforeB01, 'B01 pending approval denied')
  const b01rejectedReq = await requestApproval(projA, supplierA, 100, 'C55 B01 rejected')
  await decideFinancialApproval(b01rejectedReq.id, 'rejected', dir1Id, 'no')
  err = await caught(() => advance(projA, supplierA, 100, b01rejectedReq.id, 'C55 B01 rejected'))
  assert(err.length > 0 && await txCount(projA) === beforeB01, 'B01 rejected approval denied')
  console.log('C55_B01_ADVANCE_REQUIRES_APPROVED_APPROVAL_PENDING_REJECTED_UNKNOWN_DENIED_PASS')

  // B02 — approved exact posts one cash Transaction + doc + credit, consumes approval.
  const b02 = await approvedApproval(projA, supplierA, 9000, 'C55 B02 advance')
  const b02res = await advance(projA, supplierA, 9000, b02.id, 'C55 B02 advance')
  const txB02 = await root.transaction.findUniqueOrThrow({ where: { id: b02res.transactionId } })
  const docB02 = await root.financeCashDocument.findUniqueOrThrow({ where: { transactionId: txB02.id } })
  const creditB02 = await root.financeCredit.findUniqueOrThrow({ where: { id: b02res.creditId } })
  const apprB02 = await root.approvalRequest.findUniqueOrThrow({ where: { id: b02.id } })
  assert(txB02.type === 'expense' && txB02.source === 'supplier_advance' && Number(txB02.amount) === 9000 && docB02.kind === 'SUPPLIER_ADVANCE' && docB02.amountKopecks === 900_000n && creditB02.kind === 'SUPPLIER_ADVANCE' && creditB02.originalKopecks === 900_000n && creditB02.remainingKopecks === 900_000n, 'B02 one cash/doc/credit exact')
  assert(apprB02.status === 'consumed' && apprB02.consumedBy === adminId && apprB02.consumedCommandKey === txB02.externalId && apprB02.consumedAt !== null, 'B02 approval consumed by command')
  const cmdRow = await root.financialCommand.findUniqueOrThrow({ where: { idempotencyKey: txB02.externalId! } })
  assert(cmdRow.commandType === 'SUPPLIER_ADVANCE' && cmdRow.status === 'POSTED' && (cmdRow.resultJson as any)?.approvalId === b02.id, 'B02 command POSTED with approvalId')
  assert(await root.costEvent.count({ where: { projectId: projA } }) === 0 && await root.revenueRecognition.count({ where: { projectId: projA } }) === 0, 'B02 no P&L')
  console.log('C55_B02_APPROVED_ADVANCE_SINGLE_CASH_DOC_CREDIT_AND_CONSUMPTION_PASS')

  // B03 — another project's approval cannot post here.
  const b03 = await approvedApproval(projB, supplierA, 1000, 'C55 B03 advance')
  const beforeB03 = await txCount(projA)
  err = await caught(() => advance(projA, supplierA, 1000, b03.id, 'C55 B03 advance'))
  assert(err.length > 0 && await txCount(projA) === beforeB03 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: b03.id } })).consumedAt === null, 'B03 approval of another project denied and unconsumed')
  console.log('C55_B03_FOREIGN_PROJECT_APPROVAL_DENIED_PASS')

  // B04 — closed period rolls back everything, approval stays approved, reopen allows posting.
  const b04 = await approvedApproval(projA, supplierA, 1100, 'C55 B04 advance')
  const period = vladivostokBusinessPeriod(now).periodKey
  const { periodCloses } = await import('@/lib/db/period-closes')
  const closed = await periodCloses.close({ period, note: 'C55 B04 closed period' }, accId)
  const beforeB04 = await txCount(projA)
  const cmdCountBeforeB04 = await root.financialCommand.count({ where: { commandType: 'SUPPLIER_ADVANCE', projectId: projA } })
  err = await caught(() => advance(projA, supplierA, 1100, b04.id, 'C55 B04 advance'))
  assert(err.length > 0 && await txCount(projA) === beforeB04 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: b04.id } })).status === 'approved' && (await root.approvalRequest.findUniqueOrThrow({ where: { id: b04.id } })).consumedAt === null, 'B04 closed period rollback leaves approval approved')
  assert(await root.financialCommand.count({ where: { commandType: 'SUPPLIER_ADVANCE', projectId: projA } }) === cmdCountBeforeB04, 'B04 rolled-back claim leaves no FinancialCommand')
  await periodCloses.reopen(closed.period.id, { reason: 'C55 B04 cleanup' }, accId)
  const okB04 = await advance(projA, supplierA, 1100, b04.id, 'C55 B04 advance')
  assert(okB04.creditId && await txCount(projA) === beforeB04 + 1, 'B04 after reopen same approval posts')
  console.log('C55_B04_CLOSED_PERIOD_FULL_ROLLBACK_APPROVAL_NOT_CONSUMED_REOPEN_POSTS_PASS')

  // B05 — non-finance actor denied; admin (finance) allowed.
  const b05 = await approvedApproval(projA, supplierA, 1200, 'C55 B05 advance')
  err = await caught(() => advance(projA, supplierA, 1200, b05.id, 'C55 B05 advance', storeId))
  assert(err.length > 0 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: b05.id } })).consumedAt === null, 'B05 storekeeper executor denied')
  console.log('C55_B05_NON_FINANCE_EXECUTOR_DENIED_PASS')

  // B06 — two independent approvals with equal values are both legitimate (D06).
  const b06x = await approvedApproval(projA, supplierA, 1300, 'C55 B06 identical')
  const b06y = await approvedApproval(projA, supplierA, 1300, 'C55 B06 identical')
  assert(b06x.id !== b06y.id, 'B06 independent approvals distinct')
  const beforeB06 = await txCount(projA)
  const b06r1 = await advance(projA, supplierA, 1300, b06x.id, 'C55 B06 identical')
  const b06r2 = await advance(projA, supplierA, 1300, b06y.id, 'C55 B06 identical')
  assert(b06r1.creditId !== b06r2.creditId && await txCount(projA) === beforeB06 + 2, 'B06 both identical-value advances posted independently')
  console.log('C55_B06_TWO_INDEPENDENT_IDENTICAL_APPROVALS_BOTH_POST_PASS')

  // H01 — direct DML cannot bypass approval (full forged supplier advance and bare CLIENT_REFUND command).
  const h1proj = await mkProject('h01')
  const periodNow = vladivostokBusinessPeriod(now)
  const h1key = `supplier-advance:${h1proj}:${RUN}-h01-key`, h1tx = `${RUN}-h01-tx`, h1doc = `${RUN}-h01-doc`, h1credit = `${RUN}-h01-credit`
  let h1 = ''
  try {
    await root.$transaction(async tx => {
      await tx.$executeRawUnsafe(`INSERT INTO "FinancialCommand" ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","status","updatedAt") VALUES ($1,'SUPPLIER_ADVANCE',$2,'PROJECT',$3,$3,'h01','IN_PROGRESS',now())`, h1key, adminId, h1proj)
      await tx.$executeRawUnsafe(`INSERT INTO "Transaction" (id,"projectId","counterpartyId","categoryId","createdBy",date,amount,type,status,source,"externalId",description,"updatedAt") VALUES ($1,$2,$3,$4,$5,$7::date,10000,'expense','confirmed','supplier_advance',$6,'forged',now())`, h1tx, h1proj, supplierA, `${RUN}-expense`, adminId, h1key, periodNow.businessDate.toISOString().slice(0, 10))
      await tx.$executeRawUnsafe(`INSERT INTO "FinanceCashDocument" (id,"transactionId",kind,"projectId","counterpartyId","amountKopecks","businessDate","periodKey","commandKey","createdBy") VALUES ($1,$2,'SUPPLIER_ADVANCE',$3,$4,1000000,$5::date,$6,$7,$8)`, h1doc, h1tx, h1proj, supplierA, periodNow.businessDate.toISOString().slice(0, 10), periodNow.periodKey, h1key, adminId)
      await tx.$executeRawUnsafe(`INSERT INTO "FinanceCredit" (id,kind,"projectId","counterpartyId","originalKopecks","remainingKopecks",status,"sourceCashDocumentId","commandKey","createdBy","updatedAt") VALUES ($1,'SUPPLIER_ADVANCE',$2,$3,1000000,1000000,'OPEN',$4,$5,$6,now())`, h1credit, h1proj, supplierA, h1doc, h1key, adminId)
      await tx.$executeRawUnsafe(`UPDATE "FinancialCommand" SET status='POSTED', "resultKind"='SUPPLIER_ADVANCE', "resultId"=$2, "resultJson"=$3::jsonb, "completedAt"=now(), "updatedAt"=now() WHERE "idempotencyKey"=$1`, h1key, h1tx, JSON.stringify({ approvalId: 'forged', transactionId: h1tx }))
    })
  } catch (e) { h1 = errText(e) }
  assert(h1.includes('FIN_APPROVAL_REQUIRED'), `H01 forged supplier advance rejected by deferred command approval guard (got ${h1.slice(-200)})`)
  assert(await txCount(h1proj) === 0 && await root.financeCredit.count({ where: { projectId: h1proj } }) === 0 && await root.financialCommand.count({ where: { projectId: h1proj } }) === 0, 'H01 forged rows all rolled back')
  let h1b = ''
  try {
    await root.$transaction(async tx => {
      await tx.$executeRawUnsafe(`INSERT INTO "FinancialCommand" ("idempotencyKey","commandType","actorId","scopeKind","scopeId","projectId","requestHash","status","updatedAt") VALUES ($1,'CLIENT_REFUND',$2,'PROJECT',$3,$3,'h01b','IN_PROGRESS',now())`, `${RUN}-h01b-key`, adminId, h1proj)
      await tx.$executeRawUnsafe(`UPDATE "FinancialCommand" SET status='POSTED', "resultKind"='CLIENT_REFUND', "resultJson"='{}'::jsonb, "completedAt"=now(), "updatedAt"=now() WHERE "idempotencyKey"=$1`, `${RUN}-h01b-key`)
    })
  } catch (e) { h1b = errText(e) }
  assert(h1b.includes('FIN_APPROVAL_REQUIRED'), `H01 forged CLIENT_REFUND command rejected (got ${h1b.slice(-200)})`)
  assert(await root.financialCommand.count({ where: { projectId: h1proj } }) === 0, 'H01 forged client refund command rolled back')
  console.log('C55_H01_DIRECT_DML_SUPPLIER_ADVANCE_AND_CLIENT_REFUND_REQUIRE_CONSUMED_APPROVAL_PASS')

  // H02 — binding immutability, transition matrix, director/self-approval, delete/type-reclassification forbidden.
  const h2 = await requestApproval(projA, supplierA, 1400, 'C55 H02 advance')
  const rawOpts = async (sql: string, ...params: any[]) => { try { await root.$executeRawUnsafe(sql, ...params); return '' } catch (e) { return errText(e) } }
  const t = await root.approvalRequest.findUniqueOrThrow({ where: { id: h2.id } })
  let r = await rawOpts(`UPDATE "ApprovalRequest" SET binding = jsonb_set(binding, '{amountKopecks}', '999999') WHERE id = $1`, h2.id)
  assert(r.includes('APPROVAL_BINDING_IMMUTABLE'), `H02 binding update blocked (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET type = 'payment' WHERE id = $1`, h2.id)
  assert(r.includes('APPROVAL_BINDING_IMMUTABLE'), `H02 reclassification to legacy payment blocked (${r.slice(-120)})`)
  r = await rawOpts(`DELETE FROM "ApprovalRequest" WHERE id = $1`, h2.id)
  assert(r.includes('APPROVAL_DELETE_FORBIDDEN'), `H02 delete blocked (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET status = 'approved', "decidedBy" = $2, "decidedAt" = now(), comment = 'x' WHERE id = $1`, h2.id, accId)
  assert(r.includes('APPROVAL_SELF_DECISION') || r.includes('APPROVAL_DECIDER_INVALID'), `H02 self/non-director decision blocked (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET status = 'approved', "decidedBy" = $2, "decidedAt" = now() WHERE id = $1`, h2.id, accId)
  assert(r.includes('APPROVAL_DECIDER_INVALID') || r.includes('APPROVAL_SELF_DECISION'), `H02 non-director approver blocked (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET status = 'approved', "decidedBy" = $2, "decidedAt" = now() WHERE id = $1`, h2.id, dir2Id)
  assert(r === '', `H02 valid director transition should succeed (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET status = 'pending' WHERE id = $1`, h2.id)
  assert(r.includes('APPROVAL_STATUS_TRANSITION'), `H02 approved->pending blocked (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET "decidedBy" = $2 WHERE id = $1`, h2.id, dir1Id)
  assert(r.includes('APPROVAL_DECIDER_IMMUTABLE'), `H02 decider identity change blocked (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET status = 'consumed', "consumedAt" = now(), "consumedBy" = $2, "consumedCommandKey" = $3 WHERE id = $1`, h2.id, dir2Id, `${RUN}-missing-cmd`)
  assert(r.length > 0, 'H02 consumed without command blocked by FK/deferred guard')
  const h2b = await requestApproval(projA, supplierA, 1450, 'C55 H02 rejected')
  r = await rawOpts(`UPDATE "ApprovalRequest" SET status = 'rejected', "decidedBy" = $2, "decidedAt" = now() WHERE id = $1`, h2b.id, dir1Id)
  assert(r === '', `H02 pending->rejected by director allowed (${r.slice(-120)})`)
  r = await rawOpts(`UPDATE "ApprovalRequest" SET status = 'approved', "decidedBy" = $2, "decidedAt" = now() WHERE id = $1`, h2b.id, dir1Id)
  assert(r.includes('APPROVAL_STATUS_TRANSITION'), `H02 rejected terminal blocked (${r.slice(-120)})`)
  console.log('C55_H02_BINDING_IMMUTABLE_TRANSITIONS_DIRECTOR_SEPARATION_DELETE_RECLASSIFY_DB_BLOCKED_PASS')

  // H03 — deferred command<->approval linkage: consumption without the matching POSTED command is rejected.
  const h3 = await approvedApproval(projA, supplierA, 1500, 'C55 H03 advance')
  const h3cmd = `${RUN}-h03-wrong-command`
  await root.$transaction(async tx => {
    await tx.financialCommand.create({ data: { idempotencyKey: h3cmd, commandType: 'CLIENT_RECEIPT', actorId: adminId, scopeKind: 'PROJECT', scopeId: projA, projectId: projA, requestHash: 'h03' } })
    await tx.$executeRawUnsafe(`UPDATE "FinancialCommand" SET status='POSTED', "completedAt"=now(), "resultJson"='{}'::jsonb, "updatedAt"=now() WHERE "idempotencyKey"=$1`, h3cmd)
  })
  let h3err = ''
  try {
    await root.approvalRequest.update({ where: { id: h3.id }, data: { status: 'consumed', consumedAt: now, consumedBy: adminId, consumedCommandKey: h3cmd } })
  } catch (e) { h3err = errText(e) }
  assert(h3err.includes('APPROVAL_CONSUMPTION_MISMATCH') && (await root.approvalRequest.findUniqueOrThrow({ where: { id: h3.id } })).status === 'approved', `H03 wrong-type command consumption rejected (got ${h3err.slice(-160)})`)
  const h3ok = await advance(projA, supplierA, 1500, h3.id, 'C55 H03 advance')
  assert(h3ok.creditId, 'H03 matching approved command posts and consumes')
  console.log('C55_H03_APPROVAL_CONSUMPTION_REQUIRES_MATCHING_POSTED_COMMAND_PASS')

  // H07 — replay/approval reuse/independent operations are distinct.
  const h7a = await approvedApproval(projA, supplierA, 1600, 'C55 H07 advance')
  const h7key = key('h07')
  const h7res = await financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 1600, idempotencyKey: h7key, approvalId: h7a.id, description: 'C55 H07 advance' }, adminId)
  const midCount = await txCount(projA)
  const h7replay = await financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 1600, idempotencyKey: h7key, approvalId: h7a.id, description: 'C55 H07 advance' }, adminId)
  assert(h7replay.replay === true && h7replay.transactionId === h7res.transactionId && await txCount(projA) === midCount, 'H07 replay returns original command result')
  err = await caught(() => financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 1600, idempotencyKey: key('h07-new'), approvalId: h7a.id, description: 'C55 H07 advance' }, adminId))
  assert(err.length > 0 && await txCount(projA) === midCount, 'H07 reusing consumed approval with a new command key denied')
  const h7b = await approvedApproval(projA, supplierA, 1600, 'C55 H07 advance')
  const h7res2 = await financeSupplierCredits.createAdvance({ projectId: projA, counterpartyId: supplierA, amount: 1600, idempotencyKey: key('h07-second'), approvalId: h7b.id, description: 'C55 H07 advance' }, adminId)
  assert(h7res2.creditId !== h7res.creditId && await txCount(projA) === midCount + 1, 'H07 second independent same-value approval posts as new operation')
  console.log('C55_H07_REPLAY_VS_APPROVAL_REUSE_VS_INDEPENDENT_OPERATIONS_DISTINCT_PASS')

  // ── C552-R01..R04 hardening (migration111) ──
  const rtBase = await requestApproval(projA, supplierA, 1700, 'C55 RT hardening base')
  assert(rtBase.binding && (rtBase.binding as any).supplier?.name === 'C55 supplierA', 'RT hardening base binding includes supplier snapshot')
  const rtBound = JSON.parse(JSON.stringify(rtBase.binding)) as any

  // RT01: missing amountKopecks in a raw-inserted approval binding is denied (no NULL-bypass).
  const rtMissing = JSON.parse(JSON.stringify(rtBound)); delete rtMissing.amountKopecks
  let rtErr = ''
  try {
    await root.$executeRawUnsafe(`INSERT INTO "ApprovalRequest" (id,type,"entityId",status,amount,"paymentFingerprint","requestedBy","projectId","counterpartyId",binding) VALUES ($1,'supplier_advance',$2,'pending',$3,'fp',$4,$2,$5,$6::jsonb)`, `${RUN}-rt01-bad`, projA, 1700, accId, supplierA, JSON.stringify(rtMissing))
  } catch (e) { rtErr = errText(e) }
  assert(rtErr.includes('APPROVAL_BINDING_INVALID') && await root.approvalRequest.count({ where: { id: `${RUN}-rt01-bad` } }) === 0, `RT01 missing amountKopecks binding denied (${rtErr.slice(-140)})`)
  console.log('C55_RT01_BINDING_MISSING_AMOUNTKOPECKS_DENIED_PASS')

  // RT02: forged supplier requisites with the same correct paymentRevision are denied at creation.
  const rtForged = JSON.parse(JSON.stringify(rtBound)); rtForged.supplier.bankAccount = '40800000000000000000'; rtForged.supplier.name = 'C55 forged supplier'
  rtErr = ''
  try {
    await root.$executeRawUnsafe(`INSERT INTO "ApprovalRequest" (id,type,"entityId",status,amount,"paymentFingerprint","requestedBy","projectId","counterpartyId",binding) VALUES ($1,'supplier_advance',$2,'pending',$3,'fp',$4,$2,$5,$6::jsonb)`, `${RUN}-rt02-bad`, projA, 1700, accId, supplierA, JSON.stringify(rtForged))
  } catch (e) { rtErr = errText(e) }
  assert(rtErr.includes('APPROVAL_BINDING_INVALID') && await root.approvalRequest.count({ where: { id: `${RUN}-rt02-bad` } }) === 0, `RT02 forged requisites with same paymentRevision denied (${rtErr.slice(-140)})`)
  console.log('C55_RT02_BINDING_FORGED_REQUISITES_SAME_REVISION_DENIED_PASS')

  // RT03: decidedBy filled while status stays pending is denied (field-combination check independent of transition).
  rtErr = ''
  try { await root.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET "decidedBy"=$2, "decidedAt"=now() WHERE id=$1`, rtBase.id, dir1Id) } catch (e) { rtErr = errText(e) }
  const rtAfter03 = await root.approvalRequest.findUniqueOrThrow({ where: { id: rtBase.id } })
  assert(rtErr.includes('APPROVAL_STATUS_FIELDS') && rtAfter03.status === 'pending' && rtAfter03.decidedBy === null, `RT03 decidedBy on pending denied (${rtErr.slice(-140)})`)
  console.log('C55_RT03_PENDING_WITH_DECIDEDBY_DENIED_PASS')

  // RT04: TRUNCATE of protected financial approvals is denied.
  let rtTrunc = ''
  try { await root.$executeRawUnsafe('TRUNCATE "ApprovalRequest"') } catch (e) { rtTrunc = errText(e) }
  assert(rtTrunc.includes('APPROVAL_TRUNCATE_FORBIDDEN') && await root.approvalRequest.count({ where: { id: rtBase.id } }) === 1, `RT04 TRUNCATE denied and row preserved (${rtTrunc.slice(-140)})`)
  console.log('C55_RT04_TRUNCATE_PROTECTED_APPROVALS_DENIED_PASS')

  // RT05: consumption after direct-DML revocation of the director role is denied both by service and by the DB trigger.
  const rt5 = await approvedApproval(projA, supplierA, 1800, 'C55 RT05 advance', accId, dir2Id)
  await root.$executeRawUnsafe(`DELETE FROM "UserRole" WHERE "userId"=$1 AND "roleId"=$2`, dir2Id, `${RUN}-role-director`)
  const beforeRt5 = await txCount(projA)
  rtErr = await caught(() => advance(projA, supplierA, 1800, rt5.id, 'C55 RT05 advance'))
  assert(rtErr.length > 0 && await txCount(projA) === beforeRt5 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: rt5.id } })).status === 'approved', 'RT05 service denied consumption after role revoked by direct DML')
  const rt5cmd = await root.financialCommand.findFirstOrThrow({ where: { commandType: 'SUPPLIER_ADVANCE', status: 'POSTED' }, orderBy: { createdAt: 'desc' } })
  rtErr = ''
  try { await root.$executeRawUnsafe(`UPDATE "ApprovalRequest" SET status='consumed', "consumedAt"=now(), "consumedBy"=$2, "consumedCommandKey"=$3 WHERE id=$1`, rt5.id, adminId, rt5cmd.idempotencyKey) } catch (e) { rtErr = errText(e) }
  assert(rtErr.includes('APPROVAL_DECIDER_INVALID') && (await root.approvalRequest.findUniqueOrThrow({ where: { id: rt5.id } })).status === 'approved', `RT05 DB trigger denies consumption with revoked director role (${rtErr.slice(-140)})`)
  await root.userRole.create({ data: { userId: dir2Id, roleId: `${RUN}-role-director` } })
  const rt5ok = await advance(projA, supplierA, 1800, rt5.id, 'C55 RT05 advance')
  assert(rt5ok.creditId, 'RT05 after restoring role consumption succeeds')
  console.log('C55_RT05_CONSUMPTION_AFTER_DIRECT_DML_ROLE_REVOCATION_DENIED_PASS')

  // RT06: concurrent revocation + execution — execution is delayed on the approval row lock while the
  // revocation tx deletes the role and commits; execution must then fail atomically (no cash/credit/consume).
  const rt6 = await approvedApproval(projA, supplierA, 1900, 'C55 RT06 advance', accId, dir2Id)
  const gate = new PrismaClient()
  let lockedResolve!: () => void; const lockedP = new Promise<void>(r => { lockedResolve = r })
  let release!: () => void; const releaseP = new Promise<void>(r => { release = r })
  const revokeTx = gate.$transaction(async tx => {
    await tx.$executeRawUnsafe(`DELETE FROM "UserRole" WHERE "userId"=$1 AND "roleId"=$2`, dir2Id, `${RUN}-role-director`)
    await tx.$queryRawUnsafe(`SELECT id FROM "ApprovalRequest" WHERE id=$1 FOR UPDATE`, rt6.id)
    lockedResolve()
    await releaseP
  }, { timeout: 30000, maxWait: 10000 })
  await lockedP
  const beforeRt6 = await txCount(projA)
  const rt6Attempt = advance(projA, supplierA, 1900, rt6.id, 'C55 RT06 advance').then(() => ({ ok: true, err: '' })).catch(e => ({ ok: false, err: errText(e) }))
  await new Promise(r => setTimeout(r, 500))
  const rt6MidCount = await txCount(projA)
  release()
  await revokeTx
  const rt6Outcome = await rt6Attempt
  await gate.$disconnect()
  assert(rt6MidCount === beforeRt6 && !rt6Outcome.ok && rt6Outcome.err.length > 0, `RT06 in-flight revocation blocks execution atomically (${rt6Outcome.err.slice(-140)})`)
  assert(await txCount(projA) === beforeRt6 && (await root.approvalRequest.findUniqueOrThrow({ where: { id: rt6.id } })).status === 'approved' && (await root.approvalRequest.findUniqueOrThrow({ where: { id: rt6.id } })).consumedAt === null, 'RT06 no partial rows after concurrent revocation')
  await root.userRole.create({ data: { userId: dir2Id, roleId: `${RUN}-role-director` } })
  console.log('C55_RT06_CONCURRENT_ROLE_REVOCATION_AND_ADVANCE_ATOMIC_PASS')

  // RT07: normal approval+execution after all hardening.
  const rt7 = await approvedApproval(projA, supplierA, 2000, 'C55 RT07 normal advance')
  rtErr = await caught(() => advance(projA, supplierA, 2000, rt7.id, 'C55 RT07 normal advance'))
  assert(rtErr === '' && (await root.approvalRequest.findUniqueOrThrow({ where: { id: rt7.id } })).status === 'consumed', 'RT07 normal approval and execution pass after hardening')
  console.log('C55_RT07_NORMAL_APPROVAL_AND_ADVANCE_PASS')

  // RT08: legacy payment approval unaffected by hardening.
  const rt8 = await root.approvalRequest.create({ data: { id: `${RUN}-rt08-legacy`, type: 'payment', entityId: `${RUN}-rt08-invoice`, status: 'approved', amount: '10.00', paymentFingerprint: 'legacy-fp', requestedBy: accId, decidedBy: accId, decidedAt: now } })
  assert(rt8.type === 'payment' && rt8.status === 'approved' && rt8.binding === null, 'RT08 legacy payment approval unchanged')
  console.log('C55_RT08_LEGACY_PAYMENT_APPROVAL_PASS')

  console.log('FIN_C55_APPROVAL_DB PASS')
}
main().catch(e => { console.error('FIN_C55_APPROVAL_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
