// Targeted verification for Vera fix 4e3f1039 on real disposable PostgreSQL.
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { logisticsError } from '@/lib/db/logistics-access'
import { disconnectPrisma } from '@/lib/db/prisma'
const root = new PrismaClient()
const RUN = process.env.B2_GUARD_RUN || 'g4e3'
const now = new Date('2026-12-23T01:00:00.000Z')
let pass = 0, fail = 0; const failures: string[] = []; let keySeq = 0
const admin: any = { id: `${RUN}-admin`, email: `${RUN}-admin@example.invalid`, name: 'Guard Admin', roleCodes: ['admin'], isActive: true }
const contactId = `${RUN}-contact`
function assert(c: unknown, m: string) { if (!c) throw new Error('ASSERT: ' + m) }
function et(e: any) { return `${e?.code || ''} ${e?.message || e}`.replace(/\s+/g, ' ').slice(0, 500) }
function ok(label: string, detail = '') { pass++; console.log(`PASS ${label}${detail ? ' :: ' + detail : ''}`) }
function bad(label: string, detail: string) { fail++; failures.push(label + ' :: ' + detail); console.log(`FAIL ${label} :: ${detail}`) }
async function check(label: string, fn: () => Promise<string | void>) { try { const d = await fn(); ok(label, d || '') } catch (e) { bad(label, et(e)) } }
async function makeProject(id: string, status: string) {
  const cid = `${id}-contract`
  await root.contract.create({ data: { id: cid, number: `NUM-${id}`, contactId, title: `Guard ${id}`, amount: '100000.00', currency: 'RUB', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `EXT-${id}`, name: `Guard ${id}`, contractId: cid, contactId, contractAmount: '100000.00', currency: 'RUB', managerId: admin.id, status, updatedAt: now } })
}
async function snap(projectId: string) {
  const acts = await root.acceptanceAct.findMany({ where: { projectId }, orderBy: { id: 'asc' }, select: { id: true, number: true, status: true, signedAt: true, updatedAt: true } })
  const seq = await root.acceptanceActSequence.findUnique({ where: { projectId }, select: { lastNumber: true } })
  const journal = await root.acceptanceActCreation.findMany({ where: { projectId }, orderBy: [{ requestKey: 'asc' }], select: { requestKey: true, actId: true, payloadHash: true, actorId: true } })
  return JSON.stringify({ acts, seq, journal })
}
async function outcome(fn: () => Promise<any>) {
  try { return { ok: true, value: await fn(), status: undefined as number | undefined } }
  catch (e: any) { return { ok: false, error: et(e), status: logisticsError(e, 'guard diagnostic').status } }
}
const ikey = (tag: string) => `${RUN}-${tag}-${String(++keySeq).padStart(4, '0')}-idem-key`
async function main() {
  console.log(`B2_GUARD_VERIFY START run=${RUN} exact_sha=4e3f1039fb46297a5a1b6e356b0809143880dfc2`)
  await root.user.create({ data: { id: admin.id, email: admin.email, name: admin.name, passwordHash: 'not-login', updatedAt: now } })
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'Guard Customer', updatedAt: now } })

  await check('Legacy create completed project/no act -> 409 ConflictError and DB snapshot unchanged', async () => {
    const p = `${RUN}-completed`; await makeProject(p, 'completed'); const before = await snap(p)
    const r = await outcome(() => acceptanceActs.create(p, {}, admin))
    assert(!r.ok && r.status === 409 && r.error.includes('Заказ закрыт'), `got ok=${r.ok} status=${r.status} err=${r.error}`)
    const after = await snap(p); assert(before === after, 'snapshot changed')
    assert((await root.acceptanceAct.count({ where: { projectId: p } })) === 0 && (await root.acceptanceActSequence.findUnique({ where: { projectId: p } })) === null && (await root.acceptanceActCreation.count({ where: { projectId: p } })) === 0, 'counts not zero')
    return `status=409; message=${r.error}; acts=0,seq=null,journal=0`
  })
  await check('Legacy create closed project/no act -> 409 ConflictError and DB snapshot unchanged', async () => {
    const p = `${RUN}-closed`; await makeProject(p, 'closed'); const before = await snap(p)
    const r = await outcome(() => acceptanceActs.create(p, {}, admin))
    assert(!r.ok && r.status === 409 && r.error.includes('Заказ закрыт'), `got ok=${r.ok} status=${r.status} err=${r.error}`)
    const after = await snap(p); assert(before === after, 'snapshot changed')
    return `status=409; message=${r.error}; acts=0,seq=null,journal=0`
  })
  await check('Plural createAdditional closed/completed still -> 409 and DB snapshot unchanged', async () => {
    for (const st of ['closed', 'completed']) {
      const p = `${RUN}-plural-${st}`; await makeProject(p, st); const before = await snap(p)
      const r = await outcome(() => acceptanceActs.createAdditional(p, ikey('PLURAL'), {}, admin))
      assert(!r.ok && r.status === 409 && r.error.includes('Заказ закрыт'), `${st}: got ok=${r.ok} status=${r.status} err=${r.error}`)
      const after = await snap(p); assert(before === after, `${st}: snapshot changed`)
    }
    return 'closed and completed each 409; snapshots unchanged'
  })
  await check('Legacy create open project with existing act -> 200 semantic created:false, same act, snapshot unchanged', async () => {
    const p = `${RUN}-existing-open`; await makeProject(p, 'lead')
    const first = await acceptanceActs.create(p, {}, admin); assert(first.created && first.data.number === 1, 'initial legacy created #1')
    const before = await snap(p)
    const r = await outcome(() => acceptanceActs.create(p, {}, admin))
    assert(r.ok && r.value.created === false && r.value.data.id === first.data.id, 'existing replay created:false same id')
    assert((r.value.created ? 201 : 200) === 200, 'route status from created flag must be200')
    const after = await snap(p); assert(before === after, 'snapshot changed by existing return')
    return `created:false; routeStatus=200; id=${first.data.id}; snapshot unchanged`
  })
  await check('Legacy create COMPLETED project with existing act -> unchanged existing returned (compat), no new row', async () => {
    const p = `${RUN}-existing-completed`; await makeProject(p, 'lead')
    const first = await acceptanceActs.create(p, {}, admin); await root.project.update({ where: { id: p }, data: { status: 'completed' } }); const before = await snap(p)
    const r = await outcome(() => acceptanceActs.create(p, {}, admin))
    assert(r.ok && r.value.created === false && r.value.data.id === first.data.id, `existing completed expected return existing, got ok=${r.ok} err=${r.error}`)
    const after = await snap(p); assert(before === after, 'snapshot changed')
    return `existing compatibility created:false; routeStatus=200; act #${first.data.number}; snapshot unchanged`
  })
  await check('Legacy create open project/no act -> created:true #1, route semantic201', async () => {
    const p = `${RUN}-open`; await makeProject(p, 'lead'); const before = await snap(p)
    const r = await outcome(() => acceptanceActs.create(p, {}, admin))
    assert(r.ok && r.value.created === true && r.value.data.number === 1 && r.value.data.status === 'draft', `got ok=${r.ok} err=${r.error}`)
    assert((r.value.created ? 201 : 200) === 201, 'route status from created flag must be201')
    const after = await snap(p); assert(before !== after, 'expected snapshot change creating new act')
    const seq = await root.acceptanceActSequence.findUnique({ where: { projectId: p } }); assert(seq?.lastNumber === 1, 'sequence1')
    return `created:true; routeStatus=201; #1 draft; sequence=1`
  })
  console.log(`B2_GUARD_VERIFY SUMMARY pass=${pass} fail=${fail}`)
  if (failures.length) { console.log('FAILURES:'); failures.forEach(f => console.log(' - ' + f)) }
  if (fail) process.exitCode = 1
}
main().catch(e => { console.error('B2_GUARD_VERIFY_FATAL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
