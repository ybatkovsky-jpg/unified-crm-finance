/** C6.3 LC-15 browser UAT: real Chromium project finance display compared with API and DB oracle. */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient(), RUN = process.env.HTTP_SMOKE_RUN || `c63b-${Date.now()}`, now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C63_BROWSER_ASSERT: ${m}`) }
async function main() {
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`, name = `LC15 Browser ${RUN}`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'LC15 client', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `LC15-${RUN}`.slice(0, 120), contactId, title: name, amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `LC15-${id}`, name, contractId, contactId, contractAmount: '100000.00', managerId: admin.id, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 50000, paymentMethod: 'bank', idempotencyKey: `${RUN}-lc15-receipt-0001`, description: 'LC15 receipt 50000' }, admin.id)
  // DB oracle (kopecks): contract10000000, received5000000, receivable5000000.
  const p = await root.project.findUniqueOrThrow({ where: { id }, select: { contractAmount: true } })
  const receipts = await root.transaction.aggregate({ where: { projectId: id, type: 'income', status: 'confirmed', deletedAt: null }, _sum: { amount: true } })
  const stage = await root.projectPayment.findUniqueOrThrow({ where: { id: stageId }, select: { receivedAmount: true, plannedAmount: true } })
  assert(Number(p.contractAmount) === 100000 && Number(receipts._sum.amount ?? 0) === 50000 && Number(stage.receivedAmount) === 50000 && Number(stage.plannedAmount) === 100000, 'DB oracle contract100000/received50000/receivable50000')
  const shotDir = `D:\\CLAUDE\\Project\\acl-recovery-unified-crm\\c63browser-${RUN}`; mkdirSync(shotDir, { recursive: true })
  const res = spawnSync('python', [path.resolve('scripts/fin-c6-3-browser-smoke.py')], { stdio: 'inherit', env: { ...process.env, HTTP_SMOKE_BASE_URL: process.env.HTTP_SMOKE_BASE_URL, FIN_BROWSER_PROJECT_ID: id, FIN_BROWSER_PROJECT_NAME: name, FIN_BROWSER_SHOT_DIR: shotDir } })
  assert(res.status === 0, `LC15 browser exit ${res.status}`)
  console.log(`FIN_C6_3_BROWSER PASS screenshots=${shotDir}`)
}
main().catch(e => { console.error('FIN_C6_3_BROWSER FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
