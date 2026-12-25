/** C5.5.6 OBS-03: upgrade filled pre-113 DB with EXISTING inactive client/supplier refund categories must not auto-activate them. */
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { financeCredits } from '@/lib/db/finance-credits'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { disconnectPrisma } from '@/lib/db/prisma'
import { requestClientRefundApproval, decideFinancialApproval, requestSupplierAdvanceApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C556_OBS03_RUN || `c556obs03-${Date.now()}`
const PHASE = process.env.C556_OBS03_PHASE || 'pre'
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C556_OBS03_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
async function caught(fn: () => Promise<unknown>) { try { await fn(); return '' } catch (e) { return errText(e) } }
const CLIENT_CAT = 'Возврат клиенту', SUPPLIER_CAT = 'Возврат от поставщика'
const CLIENT_ID = `${RUN}-client-inactive`, SUPPLIER_ID = `${RUN}-supplier-inactive`

async function pre() {
  const tables = await root.$queryRawUnsafe<Array<{ table_name: string }>>(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name IN ('FinanceCashDocument','ProjectPaymentRefund','ProjectPaymentReceivedJournal')`)
  const names = tables.map(t => t.table_name)
  assert(names.includes('FinanceCashDocument') && !names.includes('ProjectPaymentRefund') && !names.includes('ProjectPaymentReceivedJournal'), `OBS-03 phase pre is on filled pre-113 schema (FinanceCashDocument exists, new 116 tables do not: ${JSON.stringify(names)})`)
  const mig = await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)
  assert(Number(mig[0].c) === 112, `OBS-03 pre-schema has 112 finished migrations (got ${mig[0].c})`)
  assert(await root.financeCreditMovement.count() === 0 && await root.financeOutbox.count() === 0, 'OBS-03 pre fixture is otherwise clean')
  await root.category.create({ data: { id: CLIENT_ID, name: CLIENT_CAT, type: 'expense', isActive: false, updatedAt: now } })
  await root.category.create({ data: { id: SUPPLIER_ID, name: SUPPLIER_CAT, type: 'income', isActive: false, updatedAt: now } })
  assert(await root.category.count({ where: { name: CLIENT_CAT, type: 'expense' } }) === 1 && await root.category.count({ where: { name: SUPPLIER_CAT, type: 'income' } }) === 1, 'OBS-03 pre: existing inactive categories inserted before migrations113/114')
  console.log('C556_OBS03_PRE112_INACTIVE_RETURN_CATEGORIES_SEEDED_RUNNING_CURRENT_MIGRATIONS_NEXT')
}

async function verify() {
  const mig = await root.$queryRawUnsafe<Array<{ c: number }>>(`SELECT count(*)::int AS c FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)
  assert(Number(mig[0].c) === 116, `OBS-03 after upgrade has 116 finished migrations (got ${mig[0].c})`)
  const clientCats = await root.category.findMany({ where: { name: CLIENT_CAT, type: 'expense' } })
  const supplierCats = await root.category.findMany({ where: { name: SUPPLIER_CAT, type: 'income' } })
  assert(clientCats.length === 1 && clientCats[0].id === CLIENT_ID && clientCats[0].isActive === false, 'OBS-03 migration113 did NOT auto-activate or duplicate existing inactive «Возврат клиенту»')
  assert(supplierCats.length === 1 && supplierCats[0].id === SUPPLIER_ID && supplierCats[0].isActive === false, 'OBS-03 migration114 did NOT auto-activate or duplicate existing inactive «Возврат от поставщика»')
  assert(await root.category.count({ where: { id: { in: ['fin-client-refund-category', 'fin-supplier-refund-category'] } } }) === 0, 'OBS-03 dedicated category IDs were not inserted when same-name inactive categories already existed')

  for (const code of ['admin', 'director']) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `OBS03 ${code}`, updatedAt: now } })
  const adminId = `${RUN}-admin`, dirId = `${RUN}-director`
  for (const [id, role] of [[adminId, 'admin'], [dirId, 'director']] as const) {
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `OBS03 ${role}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${role}` } })
  }
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'OBS03 client', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `OBS03-${RUN}`.slice(0, 120), contactId, title: id, amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `OBS03-${id}`, name: id, contractId, contactId, contractAmount: '100000.00', managerId: adminId, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-income-generic`, name: 'OBS03 generic income', type: 'income', isActive: true, updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense-generic`, name: 'OBS03 generic expense', type: 'expense', isActive: true, updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 120000, paymentMethod: 'bank', idempotencyKey: `${RUN}-receipt-0001`, description: 'OBS03 receipt' }, adminId)
  const credit = await root.financeCredit.findFirstOrThrow({ where: { projectId: id, kind: 'CLIENT_OVERPAYMENT' } })

  const errClient = await caught(() => requestClientRefundApproval({ creditId: credit.id, amount: 5000, description: 'OBS03 client before activation' }, adminId))
  assert(errClient.includes('Не настроена активная расходная категория «Возврат клиенту»'), `OBS-03 inactive client category gives explicit admin-action error (${errClient.slice(0, 180)})`)
  assert(await root.approvalRequest.count({ where: { projectId: id } }) === 0, 'OBS-03 failed client approval created no ApprovalRequest')
  await root.category.update({ where: { id: CLIENT_ID }, data: { isActive: true, updatedAt: new Date() } })
  const req = await requestClientRefundApproval({ creditId: credit.id, amount: 5000, description: 'OBS03 client after activation' }, adminId)
  await decideFinancialApproval(req.id, 'approved', dirId)
  const clientRefund = await financeCredits.refundClientCredit(credit.id, { amount: 5000, idempotencyKey: `${RUN}-client-refund-01`, approvalId: req.id, description: 'OBS03 client after activation' }, adminId)
  assert(clientRefund.replay === false && clientRefund.creditRemainingKopecks === '1500000', 'OBS-03 after admin activates client category, client refund works (remaining15000)')

  const supId = `${RUN}-supplier`
  await root.counterparty.create({ data: { id: supId, name: 'OBS03 supplier', type: 'supplier', updatedAt: now } })
  const sa = await requestSupplierAdvanceApproval({ projectId: id, counterpartyId: supId, amount: 5000, description: 'OBS03 supplier advance' }, adminId)
  await decideFinancialApproval(sa.id, 'approved', dirId)
  const adv = await financeSupplierCredits.createAdvance({ projectId: id, counterpartyId: supId, amount: 5000, idempotencyKey: `${RUN}-supplier-advance-01`, approvalId: sa.id, description: 'OBS03 supplier advance' }, adminId)
  const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10)
  const kSup = `${RUN}-supplier-refund-01`
  const errSup = await caught(() => financeSupplierCredits.refundSupplierCredit(adv.creditId, { amount: 1000, idempotencyKey: kSup, date: yesterday, description: 'OBS03 supplier before activation' }, adminId))
  assert(errSup.includes('Не настроена активная доходная категория «Возврат от поставщика»'), `OBS-03 inactive supplier category gives explicit admin-action error (${errSup.slice(0, 180)})`)
  assert(await root.transaction.count({ where: { projectId: id, source: 'supplier_refund' } }) === 0, 'OBS-03 failed supplier refund created no row')
  await root.category.update({ where: { id: SUPPLIER_ID }, data: { isActive: true, updatedAt: new Date() } })
  const supRefund = await financeSupplierCredits.refundSupplierCredit(adv.creditId, { amount: 1000, idempotencyKey: kSup, date: yesterday, description: 'OBS03 supplier before activation' }, adminId)
  assert(supRefund.replay === false && supRefund.creditRemainingKopecks === '400000', 'OBS-03 after admin activates supplier category, supplier refund works (remaining4000)')
  console.log('C556_OBS03_EXISTING_INACTIVE_CLIENT_AND_SUPPLIER_CATEGORIES_NOT_AUTO_ACTIVATED_EXPLICIT_ERROR_ADMIN_ACTIVATION_WORKS_PASS')
}

(PHASE === 'pre' ? pre() : PHASE === 'verify' ? verify() : Promise.reject(new Error('bad phase'))).catch(e => { console.error('FIN_C556_OBS03 FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
