/** FIN-C.5.4 RT07/RT08 realPG: deleted-project denial and inter-project offset denial. */
import { PrismaClient } from '@prisma/client'
import { financeSupplierCredits } from '@/lib/db/finance-supplier-credits'
import { projects } from '@/lib/db/projects'
import { disconnectPrisma } from '@/lib/db/prisma'
import { currentPaymentFingerprint } from '@/lib/db/payment-fingerprint'
import { decideFinancialApproval, requestSupplierAdvanceApproval } from '@/lib/db/finance-approvals'

const root = new PrismaClient()
const RUN = process.env.C54_RT_RUN_ID || `c54rtdb-${Date.now()}`
const now = new Date()
const ROLE_CODES = ['admin', 'director', 'accountant', 'manager_designer', 'technologist', 'supply', 'installer', 'storekeeper'] as const
const FINANCE_ROLES = new Set(['admin', 'director', 'accountant'])
const actorId = `${RUN}-admin`
const directorId = `${RUN}-director-fixture`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C54_RT_DB_ASSERT: ${m}`) }
function errText(e: unknown) { return e instanceof Error ? e.message : String(e) }
function statusOf(e: unknown) { return (e as { statusCode?: number }).statusCode }

async function makeProject(tag: string, managerId: string, supplierId: string, invoiceAmount?: string) {
  const id = `${RUN}-${tag}`, contact = `${id}-contact`, contract = `${id}-contract`, invoice = `${id}-invoice`
  await root.contact.create({ data: { id: contact, type: 'company', companyName: `C54 RT ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contract, number: `C54RT-${id}`, contactId: contact, title: `C54 RT ${tag}`, amount: invoiceAmount ?? '180000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C54RT-${id}`, name: `C54 RT ${tag}`, contractId: contract, contactId: contact, contractAmount: invoiceAmount ?? '180000.00', managerId, updatedAt: now } })
  if (invoiceAmount) {
    await root.invoice.create({ data: { id: invoice, number: `C54RT-INV-${id}`, projectId: id, supplierId, totalAmount: invoiceAmount, status: 'approved', updatedAt: now } })
    const row = await root.invoice.findUniqueOrThrow({ where: { id: invoice } })
    await root.approvalRequest.create({ data: { id: `${id}-approval`, type: 'payment', entityId: invoice, status: 'approved', amount: invoiceAmount, paymentFingerprint: await currentPaymentFingerprint(root as any, row), requestedBy: actorId, decidedBy: actorId, decidedAt: now } })
  }
  return { id, invoice }
}

async function main() {
  console.log(`FIN_C54_RT_DB START ${RUN}`)
  await root.counterparty.create({ data: { id: `${RUN}-supplier`, name: 'C54 RT supplier', type: 'supplier', updatedAt: now } })
  await root.category.create({ data: { id: `${RUN}-expense`, name: 'C54 RT expense', type: 'expense', isActive: true, updatedAt: now } })
  for (const code of ROLE_CODES) await root.role.create({ data: { id: `${RUN}-role-${code}`, code, name: `C54 RT ${code}`, updatedAt: now } })
  await root.user.create({ data: { id: actorId, email: `${actorId}@invalid`, name: 'C54 RT admin', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: actorId, roleId: `${RUN}-role-admin` } })
  await root.user.create({ data: { id: directorId, email: `${directorId}@invalid`, name: 'C54 RT director', passwordHash: 'not-login', updatedAt: now } })
  await root.userRole.create({ data: { userId: directorId, roleId: `${RUN}-role-director` } })

  const supplierId = `${RUN}-supplier`
  const p1 = await makeProject('p1', actorId, supplierId, '180000.00')
  const p1Approval = await requestSupplierAdvanceApproval({ projectId: p1.id, counterpartyId: supplierId, amount: 50000, description: 'C54 RT07/08 advance' }, actorId)
  await decideFinancialApproval(p1Approval.id, 'approved', directorId)
  const adv = await financeSupplierCredits.createAdvance({ projectId: p1.id, counterpartyId: supplierId, amount: 50000, idempotencyKey: `${RUN}-advance-p1-key`, approvalId: p1Approval.id, description: 'C54 RT07/08 advance' }, actorId)
  const creditBefore = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  assert(creditBefore.remainingKopecks === 5_000_000n, 'fixture credit 50000')

  // RT08: an approved invoice of the SAME supplier but ANOTHER project must be denied.
  const p2 = await makeProject('p2', actorId, supplierId, '80000.00')
  let inter = ''
  try {
    await financeSupplierCredits.offsetSupplierCreditToInvoice(adv.creditId, { invoiceId: p2.invoice, amount: 1000, idempotencyKey: `${RUN}-interproject-offset-key` }, actorId)
  } catch (e) { inter = errText(e) }
  assert(inter.length > 0, 'RT08 inter-project offset must throw')
  const creditAfterInter = await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })
  const inv2AfterInter = await root.invoice.findUniqueOrThrow({ where: { id: p2.invoice } })
  assert(creditAfterInter.remainingKopecks === 5_000_000n && await root.financeCreditMovement.count({ where: { creditId: adv.creditId } }) === 0, 'RT08 inter-project denial leaves credit/movements unchanged')
  assert(inv2AfterInter.paidAt === null && await root.transaction.count({ where: { projectId: p2.id } }) === 0, 'RT08 inter-project denial creates no cash/paid invoice')
  console.log(`C54_RT08_INTERPROJECT_OFFSET_DENIED_PASS detail=${inter.replace(/\s+/g, ' ').slice(0, 120)}`)
  // Positive control: the same credit can offset an approved invoice of its own project.
  const ok = await financeSupplierCredits.offsetSupplierCreditToInvoice(adv.creditId, { invoiceId: p1.invoice, amount: 1000, idempotencyKey: `${RUN}-ownproject-offset-key` }, actorId)
  assert(ok.amountKopecks === '100000' && (await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })).remainingKopecks === 4_900_000n, 'RT08 own-project offset succeeds (positive control)')
  console.log('C54_RT08_OWN_PROJECT_OFFSET_POSITIVE_CONTROL_PASS')

  // RT07a: the real domain deletion path refuses a project that has a credit/financial documents.
  const txBeforeDelete = await root.transaction.count({ where: { projectId: p1.id } })
  let domainErr: unknown = null
  try { await projects.softDelete(p1.id) } catch (e) { domainErr = e }
  const domainDelete = errText(domainErr)
  const p1After = await root.project.findUniqueOrThrow({ where: { id: p1.id } })
  assert(domainDelete.length > 0 && statusOf(domainErr) === 409, 'RT07 domain softDelete refused with 409')
  assert(p1After.deletedAt === null && await root.transaction.count({ where: { projectId: p1.id } }) === txBeforeDelete && (await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })).remainingKopecks === 4_900_000n, 'RT07 denied domain deletion changed nothing')
  console.log('C54_RT07_DOMAIN_SOFT_DELETE_WITH_CREDIT_DENIED_PASS')

  // RT07b: direct UPDATE of deletedAt (ORM and raw SQL) is rejected by the existing DB retention trigger.
  let ormDelete = '', ormCode = ''
  try { await root.project.update({ where: { id: p1.id }, data: { deletedAt: new Date(), updatedAt: new Date() } }) } catch (e) { ormDelete = errText(e); ormCode = (e as { code?: string }).code ?? '' }
  let rawDelete = '', rawCode = ''
  try { await root.$executeRawUnsafe('UPDATE "Project" SET "deletedAt"=now(), "updatedAt"=now() WHERE id = $1', p1.id) } catch (e) { rawDelete = errText(e); rawCode = (e as { code?: string }).code ?? '' }
  const p1AfterDirect = await root.project.findUniqueOrThrow({ where: { id: p1.id } })
  assert(ormDelete.length > 0 && ormCode === 'P2003', `RT07 ORM UPDATE deletedAt denied by FK/trigger (got ${ormCode})`)
  assert(rawDelete.includes('financial_retention') && rawCode === 'P2010' && p1AfterDirect.deletedAt === null, `RT07 DB retention trigger rejects direct deletedAt update (got ${rawCode}: ${rawDelete.slice(-160)})`)
  assert((await root.financeCredit.findUniqueOrThrow({ where: { id: adv.creditId } })).remainingKopecks === 4_900_000n && await root.transaction.count({ where: { projectId: p1.id } }) === txBeforeDelete, 'RT07 DB trigger rejection leaves credit/cash unchanged')
  console.log(`C54_RT07_DB_RETENTION_TRIGGER_REJECTS_DIRECT_DELETE_PASS orm=${ormCode} raw=${rawCode} trigger=financial_retention`)

  // RT07c: a truly empty project has a valid domain deletion; an advance in that already-deleted project is denied for every role.
  const empty = await makeProject('p3-empty', actorId, supplierId)
  const deleted = await projects.softDelete(empty.id)
  assert(deleted.deletedAt !== null, 'RT07 empty project domain softDelete succeeds')
  console.log('C54_RT07_EMPTY_PROJECT_DOMAIN_SOFT_DELETE_PASS')
  const txBeforeRoles = await root.transaction.count({ where: { projectId: empty.id } })
  const denied: string[] = []
  for (const code of ROLE_CODES) {
    const id = `${RUN}-actor-${code}`
    await root.user.create({ data: { id, email: `${id}@invalid`, name: `C54 RT ${code}`, passwordHash: 'not-login', updatedAt: now } })
    await root.userRole.create({ data: { userId: id, roleId: `${RUN}-role-${code}` } })
    let error = ''
    let status: number | undefined
    try {
      await financeSupplierCredits.createAdvance({ projectId: empty.id, counterpartyId: supplierId, amount: 1000, idempotencyKey: `${RUN}-deleted-${code}-key`, approvalId: 'not-issued-for-deleted-project' }, id)
    } catch (e) { error = errText(e); status = statusOf(e) }
    assert(error.length > 0, `RT07 createAdvance in deleted project denied for ${code}`)
    if (FINANCE_ROLES.has(code)) assert(status === 404 && error.includes('Проект не найден'), `RT07 finance role ${code} denied by active-project lookup (404)`)
    else assert(status === 403, `RT07 non-finance role ${code} denied by fresh finance permission (403)`)
    denied.push(`${code}:${status}`)
  }
  assert(await root.transaction.count({ where: { projectId: empty.id } }) === txBeforeRoles && await root.financeCredit.count({ where: { projectId: empty.id } }) === 0 && await root.financeCashDocument.count({ where: { projectId: empty.id } }) === 0 && await root.financialCommand.count({ where: { projectId: empty.id } }) === 0, 'RT07 all-role denials created no transaction/credit/doc/command rows')
  assert((await root.project.findUniqueOrThrow({ where: { id: empty.id } })).deletedAt !== null, 'RT07 deletedAt remains set')
  console.log(`C54_RT07_CREATE_ADVANCE_IN_ALREADY_DELETED_PROJECT_ALL_ROLES_DENIED_PASS roles=${denied.join(',')}`)

  console.log('FIN_C54_RT_DB PASS')
}
main().catch(e => { console.error('FIN_C54_RT_DB FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
