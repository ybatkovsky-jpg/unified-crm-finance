/** FIN-C.5.5.6.2 real browser regression driver: seeds a project/receipt in the running seeded DB and runs Chromium via Python Playwright. */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { PrismaClient } from '@prisma/client'
import { projectPayments } from '@/lib/db/project-payments'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.HTTP_SMOKE_RUN || `c556b-${Date.now()}`
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C556_BROWSER_ASSERT: ${m}`) }
async function main() {
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } })
  const id = `${RUN}-project`, contactId = `${id}-contact`, contractId = `${id}-contract`, stageId = `${id}-stage`, name = `C556 Browser ${RUN}`
  const now = new Date()
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'C556 Browser customer', bankName: 'C55 Bank', bankAccount: '40702810000000000001', bankBik: '044525225', bankCorrAccount: '30101810400000000225', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `C556B-${RUN}`.slice(0, 120), contactId, title: name, amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C556B-${id}`, name, contractId, contactId, contractAmount: '100000.00', managerId: admin.id, updatedAt: now } })
  await root.projectPayment.create({ data: { id: stageId, projectId: id, paymentType: 'other', plannedPercent: 0, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(stageId, { amount: 50000, paymentMethod: 'bank', idempotencyKey: `${RUN}-browser-receipt-0001`, description: 'C556 Browser receipt' }, admin.id)
  const shotDir = `D:\\CLAUDE\\Project\\acl-recovery-unified-crm\\c556browser-${RUN}`
  mkdirSync(shotDir, { recursive: true })
  const script = path.resolve('scripts/fin-c55-6-browser-smoke.py')
  const res = spawnSync('python', [script], { stdio: 'inherit', env: { ...process.env, HTTP_SMOKE_BASE_URL: process.env.HTTP_SMOKE_BASE_URL, FIN_BROWSER_PROJECT_ID: id, FIN_BROWSER_PROJECT_NAME: name, FIN_BROWSER_SHOT_DIR: shotDir } })
  assert(res.status === 0, `Python Playwright real-browser smoke exit ${res.status}; screenshots=${shotDir}`)
  console.log(`FIN_C556_BROWSER PASS screenshots=${shotDir}`)
}
main().catch(e => { console.error('FIN_C556_BROWSER FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
