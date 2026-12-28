/**
 * REL-03-CLOSURE (R3-CLOSE-03) — real PostgreSQL verification of fresh U0/U1
 * authority checks for critical SEC102 operations:
 *  - invoice update after role revocation / deactivation;
 *  - payment-stage update/delete after role revocation / deactivation;
 *  - project soft-delete after administrator deactivation;
 *  - snapshots prove no records were changed by rejected operations;
 *  - an active authorized actor can still complete the operation.
 *
 * Run on a fresh isolated PostgreSQL database with all migrations applied:
 *   npx tsx scripts/fin-rel03-closure-db-verify.ts
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

process.env.AUTH_SECRET ||= 'rel03-closure-db-verify-test-only-not-production'
let prisma!: typeof import('@/lib/db/prisma').prisma
let invoices!: typeof import('@/lib/db/invoices').invoices
let projectPayments!: typeof import('@/lib/db/project-payments').projectPayments
let projects!: typeof import('@/lib/db/projects').projects

const now = new Date()
const mark = `rel03-${Date.now()}-${randomUUID().slice(0, 8)}`
const roles: Record<string, { id: string }> = {}

async function ensureRole(code: string) {
  roles[code] = await prisma.role.upsert({
    where: { code }, update: {},
    create: { id: randomUUID(), code, name: code, updatedAt: now },
  })
}
async function makeUser(tag: string, roleCodes: string[]) {
  const id = randomUUID()
  const email = `closure-${tag}-${mark}@example.invalid`
  await prisma.user.create({ data: { id, email, name: email, passwordHash: 'disabled', isActive: true, updatedAt: now } })
  await prisma.userRole.createMany({ data: roleCodes.map((c) => ({ userId: id, roleId: roles[c].id })) })
  return id
}
async function setRoles(userId: string, codes: string[]) {
  await prisma.userRole.deleteMany({ where: { userId } })
  await prisma.userRole.createMany({ data: codes.map((c) => ({ userId, roleId: roles[c].id })) })
}
async function setActive(userId: string, isActive: boolean) {
  await prisma.user.update({ where: { id: userId }, data: { isActive } })
}
async function makeProject(tag: string, managerId: string) {
  return prisma.project.create({
    data: { id: randomUUID(), externalNumber: `CLOSURE-${tag}-${mark}`, name: `Closure ${tag}`, managerId, contractAmount: 1000, updatedAt: now },
  })
}
async function makeSupplier() {
  return prisma.counterparty.create({ data: { id: randomUUID(), name: `Supplier ${mark}`, type: 'supplier', updatedAt: now } })
}
async function makeInvoice(projectId: string, supplierId: string) {
  return prisma.invoice.create({
    data: { id: randomUUID(), number: `INV-CLOSURE-${mark}-${randomUUID().slice(0, 6)}`, projectId, supplierId, totalAmount: 100, status: 'received', updatedAt: now },
  })
}
async function expectForbidden(label: string, fn: () => Promise<unknown>) {
  await assert.rejects(fn, (error: unknown) => {
    const e = error as { statusCode?: number; message?: string }
    return e?.statusCode === 403 || /Недостаточно/.test(e?.message ?? '')
  }, `${label}: expected permission rejection`)
  console.log(`REL03_CLOSURE_REJECT_PASS ${label}`)
}

async function main() {
  prisma = (await import('@/lib/db/prisma')).prisma
  invoices = (await import('@/lib/db/invoices')).invoices
  projectPayments = (await import('@/lib/db/project-payments')).projectPayments
  projects = (await import('@/lib/db/projects')).projects
  for (const code of ['admin', 'director', 'accountant', 'supply', 'storekeeper', 'technologist', 'manager_designer', 'installer']) await ensureRole(code)

  // ---------- 1. Invoice update: role revocation and deactivation ----------
  const invoiceActor = await makeUser('invoice', ['supply'])
  const project1 = await makeProject('invoice', invoiceActor)
  const supplier = await makeSupplier()
  const invoice = await makeInvoice(project1.id, supplier.id)
  await invoices.update(invoice.id, { notes: 'before-revoke' }, {}, invoiceActor)
  const invBefore = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, select: { notes: true, status: true, updatedAt: true } })
  assert.equal(invBefore.notes, 'before-revoke')

  await setRoles(invoiceActor, ['installer']) // procurement right revoked
  await expectForbidden('invoice.update after role revocation', () => invoices.update(invoice.id, { notes: 'after-revoke' }, {}, invoiceActor))
  const invAfterRevoke = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, select: { notes: true, status: true, updatedAt: true } })
  assert.deepEqual(invAfterRevoke, invBefore, 'rejected invoice update must not change the invoice')

  await setRoles(invoiceActor, ['supply'])
  await setActive(invoiceActor, false)
  await expectForbidden('invoice.update after deactivation', () => invoices.update(invoice.id, { notes: 'after-deactivate' }, {}, invoiceActor))
  const invAfterDeactivate = await prisma.invoice.findUniqueOrThrow({ where: { id: invoice.id }, select: { notes: true, status: true, updatedAt: true } })
  assert.deepEqual(invAfterDeactivate, invBefore, 'rejected invoice update (deactivated) must not change the invoice')
  console.log('REL03_CLOSURE_INVOICE_NO_CHANGES_PASS')

  // ---------- 2. Payment stage update/delete: role revocation and deactivation ----------
  const payActor = await makeUser('payment', ['accountant'])
  const project2 = await makeProject('payment', payActor)
  const stages = await projectPayments.ensureDefaultStages(project2.id)
  const stage = stages.find((s) => s.paymentType === 'prepayment') ?? stages[0]
  assert.ok(stage, 'default payment stages must be created')
  await projectPayments.update(stage.id, { plannedAmount: 600 }, payActor)
  const stageBefore = await prisma.projectPayment.findUniqueOrThrow({ where: { id: stage.id }, select: { plannedAmount: true, plannedPercent: true, notes: true, updatedAt: true } })

  await setRoles(payActor, ['installer']) // finance right revoked
  await expectForbidden('projectPayments.update after role revocation', () => projectPayments.update(stage.id, { plannedAmount: 700 }, payActor))
  await expectForbidden('projectPayments.delete after role revocation', () => projectPayments.delete(stage.id, undefined, payActor))
  const stageAfterRevoke = await prisma.projectPayment.findUniqueOrThrow({ where: { id: stage.id }, select: { plannedAmount: true, plannedPercent: true, notes: true, updatedAt: true } })
  assert.deepEqual(stageAfterRevoke, stageBefore, 'rejected stage operations must not change the stage')

  await setRoles(payActor, ['accountant'])
  await setActive(payActor, false)
  await expectForbidden('projectPayments.update after deactivation', () => projectPayments.update(stage.id, { plannedAmount: 800 }, payActor))
  await expectForbidden('projectPayments.delete after deactivation', () => projectPayments.delete(stage.id, undefined, payActor))
  const stageAfterDeactivate = await prisma.projectPayment.findUniqueOrThrow({ where: { id: stage.id }, select: { plannedAmount: true, plannedPercent: true, notes: true, updatedAt: true } })
  assert.deepEqual(stageAfterDeactivate, stageBefore, 'rejected stage operations (deactivated) must not change the stage')
  const stageCount = await prisma.projectPayment.count({ where: { id: stage.id } })
  assert.equal(stageCount, 1, 'stage must still exist after rejected delete')
  console.log('REL03_CLOSURE_PAYMENT_NO_CHANGES_PASS')

  // ---------- 3. Project soft-delete: administrator deactivation ----------
  const adminActor = await makeUser('admin', ['admin'])
  const project3 = await makeProject('delete', adminActor)
  await setActive(adminActor, false)
  await expectForbidden('projects.softDelete after admin deactivation', () => projects.softDelete(project3.id, adminActor))
  const projectAfter = await prisma.project.findUniqueOrThrow({ where: { id: project3.id }, select: { deletedAt: true, updatedAt: true } })
  assert.equal(projectAfter.deletedAt, null, 'rejected project deletion must not soft-delete the project')
  console.log('REL03_CLOSURE_PROJECT_NO_CHANGES_PASS')

  // ---------- 4. Authorized completion control (fresh valid actor) ----------
  const adminActive = await makeUser('admin-active', ['admin'])
  const project4 = await makeProject('delete-ok', adminActive)
  await projects.softDelete(project4.id, adminActive)
  const projectOk = await prisma.project.findUniqueOrThrow({ where: { id: project4.id }, select: { deletedAt: true } })
  assert.ok(projectOk.deletedAt, 'active authorized admin must be able to delete the project')
  const payActive = await makeUser('payment-active', ['accountant'])
  const project5 = await makeProject('payment-ok', payActive)
  const stages5 = await projectPayments.ensureDefaultStages(project5.id)
  const stage5 = stages5.find((s) => s.paymentType === 'final') ?? stages5[0]
  await projectPayments.update(stage5.id, { plannedAmount: 555 }, payActive)
  const stage5row = await prisma.projectPayment.findUniqueOrThrow({ where: { id: stage5.id }, select: { plannedAmount: true } })
  assert.equal(Number(stage5row.plannedAmount), 555, 'active authorized accountant must be able to update the stage')
  await projectPayments.delete(stage5.id, undefined, payActive)
  assert.equal(await prisma.projectPayment.count({ where: { id: stage5.id } }), 0, 'active authorized accountant must be able to delete an empty stage')
  console.log('REL03_CLOSURE_AUTHORIZED_COMPLETION_PASS')

  console.log(`REL03_CLOSURE_DB_ALL_PASS mark=${mark}`)
}

void (async () => {
  try {
    await main()
  } catch (error) {
    console.error('REL03_CLOSURE_DB_FAIL', error instanceof Error ? error.message : error)
    process.exitCode = 1
  } finally {
    if (prisma) await prisma.$disconnect()
  }
})()
