/** AUTO-12: concurrent completion and metadata cost edit must leave stored cost equal to the posted cost. */
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { installations } from '@/lib/db/installation'
import { toKopecks } from '@/lib/finance/money'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient(); const RUN = process.env.AUTO12_RUN_ID || `auto12-${Date.now()}`; const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'AUTO12 verify', roleCodes: ['admin'], isActive: true }
async function main() {
  const p = `${RUN}-project`, ctc = `${RUN}-contact`, cid = `${p}-contract`
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: RUN + '-admin-role', code: 'admin', name: 'Test admin', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: RUN + '-admin-role' } })
  await root.contact.create({ data: { id: ctc, type: 'company', companyName: 'AUTO12 customer', updatedAt: now } })
  await root.contract.create({ data: { id: cid, number: `NUM-${RUN}`, contactId: ctc, title: 'AUTO12 install', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: p, externalNumber: `EXT-${RUN}`, name: 'AUTO12 install', contractId: cid, contactId: ctc, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const act = await acceptanceActs.create(p, {}, actor)
  const ob = await financeRecognition.createObligation(p, { code: 'OB-AUTO12', amountKopecks: '10000000' }, actor)
  await financeRecognition.createAllocation(p, { acceptanceActId: act.data.id, obligationId: ob.id, amountKopecks: '10000000' }, actor)
  await acceptanceActs.sign(act.data.id, {}, actor)
  const instId = `${RUN}-install`
  await root.installation.create({ data: { id: instId, projectId: p, number: 1, status: 'started', cost: '500.00', actualStartDate: now, updatedAt: now } })
  const results = await Promise.allSettled([
    installations.transitionStatus(instId, 'completed', undefined, actor),
    installations.update(instId, { cost: 999 }, actor),
  ])
  const transition = results[0], update = results[1]
  if (transition.status === 'rejected') console.error('AUTO12_TRANSITION_FAILED', transition.reason?.message || transition.reason)
  const stored = await root.installation.findUniqueOrThrow({ where: { id: instId } })
  const events = await root.costEvent.findMany({ where: { projectId: p, sourceType: 'INSTALLATION_PERFORMED', sourceId: instId }, include: { costRecognitions: true } })
  const posted = events[0]?.amountKopecks ?? -1n
  let rewriteRejected = false
  try { await installations.update(instId, { cost: 1234 }, actor) } catch (e: any) { rewriteRejected = String(e?.message || e).includes('корректирующ') }
  const finalStored = await root.installation.findUniqueOrThrow({ where: { id: instId } })
  const summary = { run: RUN, transitionFulfilled: transition.status === 'fulfilled', updateFulfilled: update.status === 'fulfilled', storedCostKopecks: toKopecks(stored.cost).toString(), postedCostKopecks: posted.toString(), sameAfter: toKopecks(finalStored.cost).toString(), rewriteRejected, eventCount: events.length }
  console.log(JSON.stringify(summary))
  if (transition.status !== 'fulfilled' || events.length !== 1 || posted <= 0n || toKopecks(stored.cost) !== posted || toKopecks(finalStored.cost) !== posted || !rewriteRejected) { console.error('AUTO12_VERIFY FAIL'); process.exitCode = 1 } else console.log('AUTO12_VERIFY PASS stored cost equals one posted cost and cannot be rewritten after completion')
}
main().catch(e => { console.error('AUTO12_VERIFY_FATAL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
