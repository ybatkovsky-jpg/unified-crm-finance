/** Seed a legacy partially-paid liability on schema103 (mode=seed) or verify after migration104 (mode=verify). */
import { PrismaClient } from '@prisma/client'
import { settlePerformerLiability } from '@/lib/db/finance-liability'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const mode = process.env.C3_UPGRADE_MODE
const RUN = process.env.C3_RUN_ID || 'c3upgrade'
const now = new Date()
const actor: any = { id: `${RUN}-admin`, email: `${RUN}@invalid`, name: 'C3 upgrade', roleCodes: ['admin'], isActive: true }
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C3_UPGRADE_ASSERT: ${m}`) }

async function seed() {
  await root.user.create({ data: { id: actor.id, email: actor.email, name: actor.name, passwordHash: 'not-login', updatedAt: now } })
  await root.role.create({ data: { id: `${RUN}-role-admin`, code: 'admin', name: 'Admin upgrade', updatedAt: now } })
  await root.userRole.create({ data: { userId: actor.id, roleId: `${RUN}-role-admin` } })
  await root.category.create({ data: { id: `${RUN}-payout-cat`, name: 'Legacy payout', type: 'expense', updatedAt: now } })
  await root.setting.create({ data: { id: `${RUN}-payout-setting`, key: 'finance.performerPayoutCategoryId', value: `${RUN}-payout-cat` } })
  const contactId = `${RUN}-contact`, contractId = `${RUN}-contract`, projectId = `${RUN}-project`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'Legacy customer', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `${RUN}-num`, contactId, title: 'Legacy', amount: '1000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `${RUN}-ext`, name: 'Legacy payout', contractId, contactId, contractAmount: '1000.00', managerId: actor.id, updatedAt: now } })
  const costId = `${RUN}-cost`, liabilityId = `${RUN}-liability`, accrueCmd = `${RUN}-accrue-command`, settleCmd = `${RUN}-legacy-settle-command`
  await root.$transaction(async tx => {
    await tx.financialCommand.create({ data: { idempotencyKey: accrueCmd, commandType: 'DESIGNER_BONUS_EARNED', actorId: actor.id, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash: 'legacy-accrue' } })
    await tx.costEvent.create({ data: { id: costId, projectId, allocationId: null, costClass: 'DIRECT_LABOR', sourceType: 'DIRECT_LABOR_TIME', sourceId: `${RUN}-legacy-labor`, sourceRevision: 1, amountKopecks: 25_000n, entryType: 'ORIGINAL', occurredAt: now, businessDate: now, periodKey: now.toISOString().slice(0, 7), commandKey: accrueCmd, entryKey: `${RUN}-legacy-cost-entry` } })
    await tx.performerLiability.create({ data: { id: liabilityId, costEventId: costId, performerId: actor.id, amountKopecks: 25_000n, outstandingKopecks: 15_000n, status: 'PARTIAL', updatedAt: now } })
    await tx.financialCommand.create({ data: { idempotencyKey: settleCmd, commandType: 'PERFORMER_SETTLEMENT', actorId: actor.id, scopeKind: 'PROJECT', scopeId: projectId, projectId, requestHash: 'legacy-settle' } })
    await tx.$executeRawUnsafe(`INSERT INTO "PerformerLiabilityLedger" (id,"liabilityId","costEventId",kind,"amountKopecks","payoutEventId",sequence,"commandKey","businessDate","periodKey","idempotencyKey") VALUES ('${RUN}-legacy-accrue-ledger','${liabilityId}','${costId}','ACCRUE',25000,NULL,0,'${accrueCmd}','${now.toISOString().slice(0, 10)}','${now.toISOString().slice(0, 7)}','${accrueCmd}')` )
    await tx.$executeRawUnsafe(`INSERT INTO "PerformerLiabilityLedger" (id,"liabilityId","costEventId",kind,"amountKopecks","payoutEventId",sequence,"commandKey","businessDate","periodKey","idempotencyKey") VALUES ('${RUN}-legacy-ledger','${liabilityId}','${costId}','SETTLE',-10000,'legacy-bank-ref-001',1,'${settleCmd}','${now.toISOString().slice(0, 10)}','${now.toISOString().slice(0, 7)}','${settleCmd}')` )
    await tx.financialCommand.update({ where: { idempotencyKey: accrueCmd }, data: { status: 'POSTED', completedAt: now, resultKind: 'COST_RECOGNITION', resultId: costId, resultJson: { legacyFixture: true } } })
    await tx.financialCommand.update({ where: { idempotencyKey: settleCmd }, data: { status: 'POSTED', completedAt: now, resultKind: 'PERFORMER_LIABILITY', resultId: liabilityId, resultJson: { ledgerId: `${RUN}-legacy-ledger`, outstandingKopecks: '15000', status: 'PARTIAL', payoutEventId: 'legacy-bank-ref-001' } } })
  })
  console.log('C3_UPGRADE_LEGACY_SEED_PASS legacy SETTLE10000, outstanding15000, no cash link column yet')
}
async function verify() {
  const migrations = await root.$queryRaw<Array<{ count: bigint }>>`SELECT count(*)::bigint AS count FROM "_prisma_migrations" WHERE rolled_back_at IS NULL AND finished_at IS NOT NULL`
  assert(Number(migrations[0].count) === 105, `migration count105 got ${migrations[0].count}`)
  const legacy = await root.performerLiabilityLedger.findUniqueOrThrow({ where: { id: `${RUN}-legacy-ledger` } })
  const liability = await root.performerLiability.findUniqueOrThrow({ where: { id: `${RUN}-liability` } })
  assert(legacy.kind === 'SETTLE' && legacy.amountKopecks === -10_000n && legacy.cashTransactionId === null && legacy.payoutEventId === 'legacy-bank-ref-001', 'historical SETTLE survives104 unchanged with null cash link')
  assert(liability.outstandingKopecks === 15_000n && liability.status === 'PARTIAL', 'historical outstanding/status unchanged')
  const discrepancy = await root.performerLiabilityLedger.findMany({ where: { kind: 'SETTLE', cashTransactionId: null, liabilityId: liability.id } })
  assert(discrepancy.length === 1, 'historical null payout appears in discrepancy register')
  const fresh = await settlePerformerLiability(liability.id, `${RUN}-after-upgrade-final`, { amountKopecks: '15000' }, actor)
  assert(!fresh.replayed && fresh.data.outstandingKopecks === '0' && typeof fresh.data.cashTransactionId === 'string', 'new payout after upgrade creates cash link')
  const oldAfter = await root.performerLiabilityLedger.findUniqueOrThrow({ where: { id: `${RUN}-legacy-ledger` } })
  const newRow = await root.performerLiabilityLedger.findUniqueOrThrow({ where: { id: fresh.data.ledgerId as string } })
  const cash = await root.transaction.findUniqueOrThrow({ where: { id: fresh.data.cashTransactionId as string } })
  assert(oldAfter.cashTransactionId === null && newRow.cashTransactionId === cash.id && cash.source === 'performer_payout' && cash.amount.toString() === '150' && cash.status === 'confirmed', 'old remains NULL, new final payout has one linked confirmed cash150.00')
  assert(await root.transaction.count({ where: { projectId: `${RUN}-project`, source: 'performer_payout' } }) === 1, 'only new payout creates cash movement')
  console.log('C3_T11_UPGRADE103_TO104_PRESERVES_HISTORICAL_NULL_AND_NEW_PAYOUT_LINKS_PASS')
}
;(mode === 'seed' ? seed() : verify()).catch(e => { console.error('C3_UPGRADE FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
