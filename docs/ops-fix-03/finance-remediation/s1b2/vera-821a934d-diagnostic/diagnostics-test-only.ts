// Independent diagnostic checks for Vera B2 WIP 821a934d. Test-only script outside runtime repo.
import { PrismaClient } from '@prisma/client'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { designerBonuses } from '@/lib/db/designer-bonus'
import { hasFullAcceptanceCoverage } from '@/lib/db/acceptance-coverage'
import { projects } from '@/lib/db/projects'
import { disconnectPrisma } from '@/lib/db/prisma'

const root = new PrismaClient()
const RUN = process.env.B2_DIAG_RUN || 'd821'
const now = new Date('2026-12-23T01:00:00.000Z')
const biz = new Date('2026-12-20T00:00:00.000Z')
let pass = 0, fail = 0
const failures: string[] = []
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))
function assert(c: unknown, m: string) { if (!c) throw new Error('ASSERT: ' + m) }
function errText(e: any) { return `${e?.code || ''} ${e?.message || e}`.replace(/\s+/g, ' ').slice(0, 700) }
function ok(label: string, detail = '') { pass++; console.log(`PASS ${label}${detail ? ' :: ' + detail : ''}`) }
function bad(label: string, detail: string) { fail++; failures.push(label + ' :: ' + detail); console.log(`FAIL ${label} :: ${detail}`) }
async function check(label: string, fn: () => Promise<string | void>) {
  try { const d = await fn(); ok(label, d || '') } catch (e) { bad(label, errText(e)) }
}
async function expectReject(label: string, fn: () => Promise<unknown>, tokens: string[]) {
  try { await fn(); bad(label, 'EXPECTED_REJECTION_NOT_RAISED') }
  catch (e) { const t = errText(e); if (tokens.some(x => t.includes(x))) ok(label, t); else bad(label, t) }
}
const admin: any = { id: `${RUN}-admin`, email: `${RUN}-admin@example.invalid`, name: 'B2 Diag Admin', roleCodes: ['admin'], isActive: true }
const outsider: any = { id: `${RUN}-outsider`, email: `${RUN}-outsider@example.invalid`, name: 'B2 Diag Outsider', roleCodes: ['manager_designer'], isActive: true }
const contactId = `${RUN}-contact`
const categoryId = `${RUN}-cat-income`
let keySeq = 0
const ikey = (tag: string) => `${RUN}-${tag}-${String(++keySeq).padStart(4, '0')}-idem-key`

async function seedBase() {
  await root.user.create({ data: { id: admin.id, email: admin.email, name: admin.name, passwordHash: 'not-login', updatedAt: now } })
  await root.user.create({ data: { id: outsider.id, email: outsider.email, name: outsider.name, passwordHash: 'not-login', updatedAt: now } })
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'B2 Diag Customer', updatedAt: now } })
  await root.category.create({ data: { id: categoryId, name: 'B2 Diag Income', type: 'income', updatedAt: now } })
}
async function makeProject(id: string, opts: { amount?: string; status?: string; contractStatus?: string } = {}) {
  const amount = opts.amount || '100000.00'
  const contractId = `${id}-contract`
  await root.contract.create({ data: { id: contractId, number: `NUM-${id}`, contactId, title: `Contract ${id}`, amount, currency: 'RUB', status: opts.contractStatus || 'signed', signedAt: opts.contractStatus === 'draft' ? null : now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `EXT-${id}`, name: `Project ${id}`, contractId, contactId, contractAmount: amount, currency: 'RUB', managerId: admin.id, status: opts.status || 'lead', updatedAt: now } })
  return contractId
}
async function makeSignedAct(id: string, projectId: string, number: number) {
  await root.acceptanceAct.create({ data: { id, projectId, number, status: 'signed', signedAt: now, signedById: admin.id, updatedAt: now } })
}
async function postRevenue(o: { id: string; projectId: string; actId: string; allocationId: string; amount: bigint; gen?: number; commandKey: string }) {
  await root.$transaction(async tx => {
    await tx.financialCommand.create({ data: { idempotencyKey: o.commandKey, commandType: 'B2_DIAG_RECOGNIZE', actorId: admin.id, scopeKind: 'PROJECT', projectId: o.projectId, requestHash: `hash-${o.id}` } })
    await tx.revenueRecognition.create({ data: { id: o.id, projectId: o.projectId, acceptanceActId: o.actId, allocationId: o.allocationId, recognitionGeneration: o.gen ?? 1, amountKopecks: o.amount, entryType: 'ORIGINAL', businessDate: biz, periodKey: '2026-12', occurredAt: now, commandKey: o.commandKey, entryKey: `entry-${o.id}` } })
    await tx.financialCommand.update({ where: { idempotencyKey: o.commandKey }, data: { status: 'POSTED', completedAt: new Date(), resultJson: { diag: true, id: o.id } } })
  })
}
async function insertReversal(tx: any, o: { id: string; projectId: string; actId: string; allocationId: string; originalId: string; originalAmount: bigint; gen?: number; commandKey: string }) {
  await tx.financialCommand.create({ data: { idempotencyKey: o.commandKey, commandType: 'B2_DIAG_REVERSE', actorId: admin.id, scopeKind: 'PROJECT', projectId: o.projectId, requestHash: `hash-${o.id}` } })
  await tx.revenueRecognition.create({ data: { id: o.id, projectId: o.projectId, acceptanceActId: o.actId, allocationId: o.allocationId, recognitionGeneration: o.gen ?? 1, amountKopecks: -o.originalAmount, entryType: 'REVERSAL', reversalOfId: o.originalId, reasonCode: 'diagnostic reversal', businessDate: biz, periodKey: '2026-12', occurredAt: now, commandKey: o.commandKey, entryKey: `entry-${o.id}` } })
  await tx.financialCommand.update({ where: { idempotencyKey: o.commandKey }, data: { status: 'POSTED', completedAt: new Date(), resultJson: { diagReversal: true, id: o.id } } })
}
async function postReversal(o: Parameters<typeof insertReversal>[1]) { await root.$transaction(async tx => insertReversal(tx, o)) }
async function addIncome(projectId: string, amount = '100000.00') {
  await root.transaction.create({ data: { id: `income-${projectId}`, projectId, categoryId, createdBy: admin.id, date: now, amount, type: 'income', status: 'confirmed', updatedAt: now } })
}
async function makeBonus(projectId: string) {
  const id = `${projectId}-bonus`
  await root.designerBonus.create({ data: { id, projectId, designerId: admin.id, percent: 0.1, amount: '100.00', status: 'pending', updatedAt: now } })
  return id
}
async function fullReadyProject(id: string, opts: { bonus?: boolean } = {}) {
  const contractId = await makeProject(id, { amount: '100000.00' })
  const actId = `${id}-act1`, obId = `${id}-ob1`, alId = `${id}-al1`, revId = `${id}-rev1`
  await makeSignedAct(actId, id, 1)
  await root.contractObligation.create({ data: { id: obId, contractId, projectId: id, code: `OB-${id}`, amountKopecks: 10000000n } })
  await root.acceptanceAllocation.create({ data: { id: alId, acceptanceActId: actId, obligationId: obId, amountKopecks: 10000000n } })
  await postRevenue({ id: revId, projectId: id, actId, allocationId: alId, amount: 10000000n, commandKey: `${id}-cmd-rev1` })
  await addIncome(id, '100000.00')
  const bonusId = opts.bonus === false ? null : await makeBonus(id)
  return { contractId, actId, obId, alId, revId, bonusId }
}
async function coverage(id: string) { return hasFullAcceptanceCoverage(root as any, id) }

async function main() {
  console.log(`B2_WIP_DIAG START run=${RUN} head_expected=821a934d`)
  await seedBase()

  // API01–API04 repository/route logic on real PG.
  await check('API01 create first via legacy then multiple unique numbered additional acts', async () => {
    const p = `${RUN}-api01`; await makeProject(p)
    const a1 = await acceptanceActs.create(p, {}, admin)
    assert(a1.created && a1.data.number === 1, 'legacy first act number1 created')
    const a2 = await acceptanceActs.createAdditional(p, ikey('API01-A'), {}, admin)
    const a3 = await acceptanceActs.createAdditional(p, ikey('API01-B'), {}, admin)
    assert(a2.created && a3.created, 'both additional created')
    const list = await acceptanceActs.listByProject(p, admin)
    assert(JSON.stringify(list.map(a => a.number)) === '[1,2,3]', 'sorted numbers 1,2,3')
    return `numbers=${list.map(a => a.number).join(',')}`
  })
  await check('API02 identical repeated create key returns same act, no duplicate', async () => {
    const p = `${RUN}-api02`; await makeProject(p)
    const key = ikey('API02-SAME')
    const first = await acceptanceActs.createAdditional(p, key, { notes: 'same payload' }, admin)
    const repeat = await acceptanceActs.createAdditional(p, key, { notes: 'same payload' }, admin)
    assert(first.created && first.data.id === repeat.data.id && !repeat.created, 'same act replay created:false')
    assert(await root.acceptanceAct.count({ where: { projectId: p } }) === 1, 'one act row')
    assert(await root.acceptanceActCreation.count({ where: { projectId: p } }) === 1, 'one creation row')
    return `id=${first.data.id};created=${first.created}->${repeat.created}`
  })
  await expectReject('API03 same key changed payload rejected 409 ConflictError', async () => {
    const p = `${RUN}-api02`; const key = `${RUN}-API02-SAME-0001-idem-key` // same key from API02 first generated? resolved below instead
    // Use a dedicated project/key to avoid relying on generated sequence.
    const p3 = `${RUN}-api03`; await makeProject(p3)
    const k = ikey('API03')
    await acceptanceActs.createAdditional(p3, k, { notes: 'first' }, admin)
    return acceptanceActs.createAdditional(p3, k, { notes: 'changed' }, admin)
  }, ['Ключ запроса уже использован', 'Conflict'])
  await check('API04 delete draft then new additional act does not reuse number', async () => {
    const p = `${RUN}-api04`; await makeProject(p)
    const first = await acceptanceActs.createAdditional(p, ikey('API04-A'), {}, admin)
    await acceptanceActs.delete(first.data.id, admin)
    const next = await acceptanceActs.createAdditional(p, ikey('API04-B'), {}, admin)
    assert(next.created && next.data.number > first.data.number, `number increased ${first.data.number}->${next.data.number}`)
    const seq = await root.acceptanceActSequence.findUnique({ where: { projectId: p } })
    assert(seq?.lastNumber === next.data.number, 'sequence retains next number')
    return `deleted=#${first.data.number};new=#${next.data.number};sequence=${seq?.lastNumber}`
  })
  await check('API05 createAdditional on closed project rejected before insert', async () => {
    const p = `${RUN}-api05a`; await makeProject(p, { status: 'completed' })
    let rejected = false, text = ''
    try { await acceptanceActs.createAdditional(p, ikey('API05'), {}, admin) } catch (e) { rejected = true; text = errText(e) }
    assert(rejected && text.includes('Заказ закрыт'), 'new plural method rejects closed project')
    assert(await root.acceptanceAct.count({ where: { projectId: p } }) === 0, 'no act inserted on closed project')
    return text
  })
  await check('API05 legacy create on closed project MUST reject (potential defect probe)', async () => {
    const p = `${RUN}-api05b`; await makeProject(p, { status: 'completed' })
    try {
      const r = await acceptanceActs.create(p, {}, admin)
      throw new Error(`LEGACY_CREATE_SUCCEEDED_ON_COMPLETED_PROJECT created=${r.created} number=${r.data.number} id=${r.data.id}`)
    } catch (e: any) {
      if (String(e?.message || e).includes('LEGACY_CREATE_SUCCEEDED')) throw e
      return 'rejected: ' + errText(e)
    }
  })
  await check('API06 outsider createAdditional/list denied, DB unchanged', async () => {
    const p = `${RUN}-api06`; await makeProject(p)
    let rej = false, text = ''
    try { await acceptanceActs.createAdditional(p, ikey('API06'), {}, outsider) } catch (e) { rej = true; text = errText(e) }
    assert(rej, 'outsider create rejected')
    let rejList = false
    try { await acceptanceActs.listByProject(p, outsider) } catch { rejList = true }
    assert(rejList, 'outsider list rejected')
    assert(await root.acceptanceAct.count({ where: { projectId: p } }) === 0, 'no act row')
    assert(await root.acceptanceActCreation.count({ where: { projectId: p } }) === 0, 'no journal row')
    return text
  })

  // UI backend semantics: signing selected act only; other act unchanged.
  await check('UI02 signing selected act changes only that act status', async () => {
    const p = `${RUN}-ui02`; await makeProject(p)
    await acceptanceActs.create(p, {}, admin)
    const second = await acceptanceActs.createAdditional(p, ikey('UI02'), {}, admin)
    const signed = await acceptanceActs.sign(second.data.id, { signMethod: 'paper' }, admin)
    assert(signed.status === 'signed' && !!signed.signedAt && signed.signerType === 'legal', 'selected signed legal')
    const first = await root.acceptanceAct.findFirst({ where: { projectId: p, number: 1 } })
    assert(first?.status === 'draft' && !first?.signedAt, 'first act remains draft')
    const list = await acceptanceActs.listByProject(p, admin)
    assert(list.length === 2 && list[0].status === 'draft' && list[1].status === 'signed', 'collection statuses correct')
    return `#1=${first?.status};#2=${signed.status}`
  })
  await check('UI03 durable client request key design: failed additional retry returns one act (DB replay simulation)', async () => {
    const p = `${RUN}-ui03`; await makeProject(p)
    await acceptanceActs.create(p, {}, admin)
    const key = ikey('UI03')
    const created = await acceptanceActs.createAdditional(p, key, {}, admin)
    const retry = await acceptanceActs.createAdditional(p, key, {}, admin)
    assert(created.data.id === retry.data.id && !retry.created, 'retry after response loss replays same act')
    assert(await root.acceptanceAct.count({ where: { projectId: p } }) === 2, 'still two acts')
    return `same id=${created.data.id}; total=2 (multi-tab localStorage race not run)`
  })

  // FIN coverage small pure DB loader checks.
  await check('FIN01 partial coverage does not allow closure condition', async () => {
    const p = `${RUN}-fin01`; const contractId = await makeProject(p)
    await makeSignedAct(`${p}-a1`, p, 1); await makeSignedAct(`${p}-a2`, p, 2)
    const ob = `${p}-ob`; await root.contractObligation.create({ data: { id: ob, contractId, projectId: p, code: 'OB-FIN01', amountKopecks: 10000000n } })
    await root.acceptanceAllocation.create({ data: { id: `${p}-al1`, acceptanceActId: `${p}-a1`, obligationId: ob, amountKopecks: 4000000n } })
    await root.acceptanceAllocation.create({ data: { id: `${p}-al2`, acceptanceActId: `${p}-a2`, obligationId: ob, amountKopecks: 6000000n } })
    await postRevenue({ id: `${p}-rev1`, projectId: p, actId: `${p}-a1`, allocationId: `${p}-al1`, amount: 4000000n, commandKey: `${p}-cmd1` })
    assert(await coverage(p) === false, 'partial recognition => not covered')
    const r = await projects.getClosureReadiness(p)
    const c = r.conditions.find(c => c.key === 'act_signed')
    assert(c?.met === false, 'closure readiness act condition false')
    return `coverage=false;condition=${c?.label}`
  })
  await check('FIN02 full two-act recognition satisfies coverage condition', async () => {
    const p = `${RUN}-fin02`; const contractId = await makeProject(p)
    await makeSignedAct(`${p}-a1`, p, 1); await makeSignedAct(`${p}-a2`, p, 2)
    const ob = `${p}-ob`; await root.contractObligation.create({ data: { id: ob, contractId, projectId: p, code: 'OB-FIN02', amountKopecks: 10000000n } })
    await root.acceptanceAllocation.create({ data: { id: `${p}-al1`, acceptanceActId: `${p}-a1`, obligationId: ob, amountKopecks: 4000000n } })
    await root.acceptanceAllocation.create({ data: { id: `${p}-al2`, acceptanceActId: `${p}-a2`, obligationId: ob, amountKopecks: 6000000n } })
    await postRevenue({ id: `${p}-rev1`, projectId: p, actId: `${p}-a1`, allocationId: `${p}-al1`, amount: 4000000n, commandKey: `${p}-cmd1` })
    await postRevenue({ id: `${p}-rev2`, projectId: p, actId: `${p}-a2`, allocationId: `${p}-al2`, amount: 6000000n, commandKey: `${p}-cmd2` })
    assert(await coverage(p) === true, 'full coverage true')
    assert(await root.$transaction(tx => hasFullAcceptanceCoverage(tx as any, p)) === true, 'full coverage true inside transaction')
    const r = await projects.getClosureReadiness(p); const c = r.conditions.find(c => c.key === 'act_signed')
    assert(c?.met === true && c?.label === 'Исполнение договора подтверждено', 'closure condition met label')
    return `coverage=true; condition=${c?.label}`
  })
  await check('FIN03 reversal makes coverage incomplete', async () => {
    const p = `${RUN}-fin02`
    await postReversal({ id: `${p}-rev2-reversal`, projectId: p, actId: `${p}-a2`, allocationId: `${p}-al2`, originalId: `${p}-rev2`, originalAmount: 6000000n, gen: 1, commandKey: `${p}-cmdrev` })
    assert(await coverage(p) === false, 'coverage false after reversal')
    const r = await projects.getClosureReadiness(p); const c = r.conditions.find(c => c.key === 'act_signed')
    assert(c?.met === false, 'closure condition false after reversal')
    return 'coverage=false after -6,000,000 reversal'
  })
  await check('FIN04 full payment without full acceptance blocks bonus even overrideUnmet+reason', async () => {
    const p = `${RUN}-fin04`; await makeProject(p)
    await makeSignedAct(`${p}-a1`, p, 1); await makeSignedAct(`${p}-a2`, p, 2)
    await addIncome(p, '100000.00'); const bid = await makeBonus(p)
    let t1 = ''; try { await designerBonuses.markPaid(bid, false, admin.id) } catch (e) { t1 = errText(e) }
    assert(t1.includes('Выплата бонуса заблокирована'), 'normal blocked: ' + t1)
    let t2 = ''; try { await designerBonuses.markPaid(bid, true, admin.id, 'override test') } catch (e) { t2 = errText(e) }
    assert(t2.includes('Выплата бонуса заблокирована'), 'override also blocked: ' + t2)
    const b = await root.designerBonus.findUnique({ where: { id: bid } }); assert(b?.status === 'pending', 'bonus remains pending')
    return 'blocked normal+override; status=pending'
  })
  await check('FIN05 previously paid bonus history preserved after reversal and repeat markPaid', async () => {
    const p = `${RUN}-fin05`; const x = await fullReadyProject(p)
    const paid = await designerBonuses.markPaid(x.bonusId!, false, admin.id)
    assert(paid.status === 'paid' && paid.paidAt, 'paid before reversal')
    const paidAt = paid.paidAt!.toISOString()
    await postReversal({ id: `${p}-rev1-r`, projectId: p, actId: x.actId, allocationId: x.alId, originalId: x.revId, originalAmount: 10000000n, gen: 1, commandKey: `${p}-cmdrev` })
    assert(await coverage(p) === false, 'coverage false after reversal')
    const again = await designerBonuses.markPaid(x.bonusId!, false, admin.id)
    assert(again.status === 'paid' && again.paidAt!.toISOString() === paidAt, 'paid history unchanged')
    return 'paidAt preserved; coverage=false'
  })

  // Concurrency: same key and distinct keys.
  await check('CONC same key 10 real concurrent calls -> one act one number', async () => {
    const p = `${RUN}-conc-same`; await makeProject(p); const key = ikey('CONC-SAME')
    const rs = await Promise.all(Array.from({ length: 10 }, () => acceptanceActs.createAdditional(p, key, {}, admin).then(r => ({ ok: true, id: r.data.id, created: r.created })).catch(e => ({ ok: false, err: errText(e) }))))
    const good = rs.filter(r => (r as any).ok) as any[]; const errs = rs.filter(r => !(r as any).ok)
    assert(good.length === 10, 'all ten calls returned same replay, errors=' + errs.map(e => (e as any).err).join(' | '))
    assert(new Set(good.map(r => r.id)).size === 1, 'one act id')
    assert(good.filter(r => r.created).length === 1, 'one created:true')
    assert(await root.acceptanceAct.count({ where: { projectId: p } }) === 1, 'one row')
    assert(await root.acceptanceActCreation.count({ where: { projectId: p } }) === 1, 'one journal row')
    return `calls=10; sameId; createdTrue=${good.filter(r => r.created).length}`
  })
  await check('CONC different keys 10 real concurrent calls -> ten unique numbers', async () => {
    const p = `${RUN}-conc-diff`; await makeProject(p)
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => acceptanceActs.createAdditional(p, ikey('CONC-DIFF-' + i), {}, admin).then(r => ({ ok: true, created: r.created, number: r.data.number, id: r.data.id })).catch(e => ({ ok: false, err: errText(e) }))))
    const good = rs.filter(r => (r as any).ok) as any[]
    assert(good.length === 10, 'all created, errors=' + rs.filter(r => !(r as any).ok).map(e => (e as any).err).join(' | '))
    const nums = good.map(r => r.number).sort((a, b) => a - b)
    assert(JSON.stringify(nums) === '[1,2,3,4,5,6,7,8,9,10]', 'numbers 1..10 got ' + nums)
    assert(new Set(good.map(r => r.id)).size === 10, 'ten unique ids')
    return `numbers=${nums.join(',')}`
  })

  // Allocation concurrency helper with pg_blocking_pids.
  async function allocationRace(tag: string, isolation: 'ReadCommitted' | 'RepeatableRead', amountA: bigint, amountB: bigint, obligation: bigint, expectBoth: boolean) {
    const p = `${RUN}-${tag}`; const contractId = await makeProject(p)
    const a = `${p}-a1`, b = `${p}-a2`, ob = `${p}-ob`
    await makeSignedAct(a, p, 1); await makeSignedAct(b, p, 2)
    await root.contractObligation.create({ data: { id: ob, contractId, projectId: p, code: `OB-${tag}`, amountKopecks: obligation } })
    let release!: () => void, ready!: () => void, secondReady!: () => void
    const gate = new Promise<void>(r => release = r), firstReady = new Promise<void>(r => ready = r), secondStarted = new Promise<void>(r => secondReady = r)
    let firstPid = 0, secondPid = 0
    const first = root.$transaction(async tx => {
      firstPid = Number((await tx.$queryRawUnsafe('SELECT pg_backend_pid() AS pid') as any[])[0].pid)
      await tx.acceptanceAllocation.create({ data: { id: `${ob}-al-A`, acceptanceActId: a, obligationId: ob, amountKopecks: amountA } })
      ready(); await gate
    }, { timeout: 20000 }).then(() => ({ ok: true, error: '' }), e => ({ ok: false, error: errText(e) }))
    await firstReady
    const second = root.$transaction(async tx => {
      secondPid = Number((await tx.$queryRawUnsafe('SELECT pg_backend_pid() AS pid') as any[])[0].pid)
      await tx.$queryRawUnsafe('SELECT id FROM "ContractObligation" WHERE id=$1', ob)
      secondReady()
      await tx.acceptanceAllocation.create({ data: { id: `${ob}-al-B`, acceptanceActId: b, obligationId: ob, amountKopecks: amountB } })
    }, { isolationLevel: isolation, timeout: 20000 }).then(() => ({ ok: true, error: '' }), e => ({ ok: false, error: errText(e) }))
    let blocked = false
    try {
      await secondStarted
      for (let i = 0; i < 60; i++) {
        const rows: any[] = await root.$queryRawUnsafe('SELECT $1::int = ANY(pg_blocking_pids($2::int)) AS blocked', firstPid, secondPid)
        if (rows[0]?.blocked) { blocked = true; break }
        await sleep(100)
      }
    } finally { release() }
    const f = await first, s = await second
    const agg = await root.acceptanceAllocation.aggregate({ where: { obligationId: ob }, _sum: { amountKopecks: true } })
    const total = agg._sum.amountKopecks?.toString() || '0'
    return { blocked, f, s, total, firstPid, secondPid }
  }
  await check('CONC allocation obligation100: acts50+50 both allowed, actual lock observed', async () => {
    const r = await allocationRace('alloc-ok', 'ReadCommitted', 5000000n, 5000000n, 10000000n, true)
    assert(r.blocked, 'actual pg_blocking_pids lock wait observed')
    assert(r.f.ok && r.s.ok, `both ok first=${r.f.ok}/${r.f.error} second=${r.s.ok}/${r.s.error}`)
    assert(r.total === '10000000', 'allocated total 10000000 got ' + r.total)
    return `blocked=true;total=${r.total};pids=${r.firstPid}/${r.secondPid}`
  })
  await check('CONC allocation obligation100: acts60+60 overrun rejected ReadCommitted, lock observed', async () => {
    const r = await allocationRace('alloc-over-rc', 'ReadCommitted', 6000000n, 6000000n, 10000000n, false)
    assert(r.blocked, 'actual lock wait observed')
    assert(r.f.ok && !r.s.ok, `first ok=${r.f.ok}; second should reject got ok=${r.s.ok}`)
    assert(/FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION/.test(r.s.error), 'expected capacity rejection got ' + r.s.error)
    assert(r.total === '6000000', 'only first allocated got ' + r.total)
    return `blocked=true;secondRejected=capacity;total=${r.total}`
  })
  await check('CONC allocation obligation100: acts60+60 RepeatableRead no overrun, serialization allowed', async () => {
    const r = await allocationRace('alloc-over-rr', 'RepeatableRead', 6000000n, 6000000n, 10000000n, false)
    assert(r.blocked, 'actual lock wait observed')
    assert(r.f.ok && !r.s.ok, `first ok=${r.f.ok}; second should reject got ok=${r.s.ok}`)
    assert(/FIN_B1_ALLOCATION_EXCEEDS_OBLIGATION|40001|P2034|serialize/i.test(r.s.error), 'expected capacity or serialization error got ' + r.s.error)
    assert(r.total === '6000000', 'only first allocated got ' + r.total)
    return `blocked=true;second=${r.s.error.slice(0, 120)};total=${r.total}`
  })

  // Closure vs reversal actual completeWithCascade.
  await check('CONC close vs uncommitted reversal: actual completeWithCascade waits and does not close', async () => {
    const p = `${RUN}-close-race`; const x = await fullReadyProject(p)
    await designerBonuses.markPaid(x.bonusId!, false, admin.id)
    const rr: any = await projects.getClosureReadiness(p)
    assert(rr.ready === true, 'fixture closure readiness must be true before race, unmet=' + rr.conditions.filter((c: any) => !c.met).map((c: any) => c.key).join(','))
    let release!: () => void, ready!: () => void
    const gate = new Promise<void>(r => release = r), revReady = new Promise<void>(r => ready = r)
    let revPid = 0
    const rev = root.$transaction(async tx => {
      await tx.$queryRawUnsafe('SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)')
      revPid = Number((await tx.$queryRawUnsafe('SELECT pg_backend_pid() AS pid') as any[])[0].pid)
      await insertReversal(tx, { id: `${p}-reversal`, projectId: p, actId: x.actId, allocationId: x.alId, originalId: x.revId, originalAmount: 10000000n, gen: 1, commandKey: `${p}-cmdrev` })
      ready(); await gate
    }, { timeout: 20000 }).then(() => ({ ok: true, error: '' }), e => ({ ok: false, error: errText(e) }))
    await revReady
    let closeSettled = false
    const close = projects.completeWithCascade(p, admin).then(r => ({ ok: true, error: '', r }), e => ({ ok: false, error: errText(e), e })).finally(() => { closeSettled = true })
    let blockers: any[] = []
    for (let i = 0; i < 50; i++) {
      blockers = await root.$queryRawUnsafe(`SELECT pid::int AS pid, pg_blocking_pids(pid) AS blockers, wait_event_type, state, query FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid() AND wait_event_type='Lock' AND query LIKE '%pg_advisory_xact_lock(19261216,45)%'`) as any[]
      if (blockers.length) break
      await sleep(100)
    }
    const waited = blockers.length > 0
    let blockedByReversal = false
    for (const row of blockers) { const bs = (row.blockers || []).map((x: any) => Number(x)); if (bs.includes(revPid)) blockedByReversal = true }
    const notSettledWhileWaiting = !closeSettled
    release(); const revResult = await rev; const closeResult = await close
    assert(revResult.ok, 'reversal commits ok: ' + revResult.error)
    assert(waited && blockedByReversal && notSettledWhileWaiting, `lock evidence waited=${waited} blockedByReversal=${blockedByReversal} notSettled=${notSettledWhileWaiting} blockers=${JSON.stringify(blockers.map(b => b.blockers))}`)
    assert(!closeResult.ok, 'closure must fail after reversal')
    assert(closeResult.error.includes('Невыполненные условия закрытия') || closeResult.error.includes('Исполнение договора подтверждено'), 'close rejection reason: ' + closeResult.error)
    const after = await root.project.findUnique({ where: { id: p } }); assert(after?.status !== 'completed', 'project not completed')
    return `waited=true;blockedByReversal=true;closeRejected;projectStatus=${after?.status}`
  })

  // Bonus markPaid vs uncommitted reversal.
  await check('CONC bonus payout vs uncommitted reversal: no bypass of financial condition', async () => {
    const p = `${RUN}-bonus-race`; const x = await fullReadyProject(p)
    assert(await coverage(p) === true, 'fixture full coverage true')
    let release!: () => void, ready!: () => void
    const gate = new Promise<void>(r => release = r), revReady = new Promise<void>(r => ready = r)
    let revPid = 0
    const rev = root.$transaction(async tx => {
      await tx.$queryRawUnsafe('SELECT 1 FROM pg_advisory_xact_lock_shared(19261216,45)')
      revPid = Number((await tx.$queryRawUnsafe('SELECT pg_backend_pid() AS pid') as any[])[0].pid)
      await insertReversal(tx, { id: `${p}-reversal`, projectId: p, actId: x.actId, allocationId: x.alId, originalId: x.revId, originalAmount: 10000000n, gen: 1, commandKey: `${p}-cmdrev` })
      ready(); await gate
    }, { timeout: 20000 }).then(() => ({ ok: true, error: '' }), e => ({ ok: false, error: errText(e) }))
    await revReady
    let paidResult: any = { pending: true }
    const paid = designerBonuses.markPaid(x.bonusId!, false, admin.id).then(b => ({ ok: true, b }), e => ({ ok: false, error: errText(e) }))
    const raceResult = await Promise.race([paid.then(r => { paidResult = r; return r }), sleep(2500).then(() => null)])
    let released = false
    if (raceResult === null) { release(); released = true }
    const paidOutcome = raceResult === null ? await paid : raceResult
    if (!released) release()
    const revResult = await rev
    const final = await root.designerBonus.findUnique({ where: { id: x.bonusId! } })
    const cov = await coverage(p)
    assert(revResult.ok, 'reversal commit ok: ' + revResult.error)
    const bypassed = paidOutcome.ok && cov === false
    if (bypassed) {
      assert(false, `RACE_CONFIRMED_BONUS_PAID_WHILE_REVERSAL_UNCOMMITTED finalBonus=${final?.status} finalCoverage=${cov} paidAt=${final?.paidAt?.toISOString()}`)
    }
    assert(!paidOutcome.ok, 'markPaid unexpectedly ok with final coverage false: ' + JSON.stringify(paidOutcome).slice(0, 300))
    return `paidBlocked=true;finalCoverage=${cov};bonus=${final?.status};detail=${paidOutcome.error?.slice(0, 180)}`
  })

  console.log(`B2_WIP_DIAG SUMMARY pass=${pass} fail=${fail}`)
  if (failures.length) { console.log('FAILURES:'); for (const f of failures) console.log(' - ' + f) }
  if (fail) process.exitCode = 1
}

main().catch(e => { console.error('B2_WIP_DIAG_FATAL', e?.stack || e); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
