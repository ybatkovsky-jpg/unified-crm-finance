/** FIN-C.5.4 RT04/RT07/RT08/RT09 real HTTP on disposable seeded PostgreSQL. */
import { PrismaClient } from '@prisma/client'
import { disconnectPrisma } from '@/lib/db/prisma'
import { currentPaymentFingerprint } from '@/lib/db/payment-fingerprint'
import { hashPassword } from '@/lib/auth/password'

const root = new PrismaClient()
const base = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3180').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `c54rt-${Date.now()}`
const now = new Date()
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`C54_RT_HTTP_ASSERT: ${m}`) }
const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms))
type HttpResult = { status: number; json: any; text: string }
function cookieOf(r: Response) { const raw = (r.headers as any).getSetCookie?.() ?? [r.headers.get('set-cookie') || '']; return raw.flatMap((v: string) => v.split(/,(?=\s*pro_session=)/)).find((v: string) => v.trim().startsWith('pro_session='))?.split(';')[0].trim() || '' }
async function login(email: string, password: string) { const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) }); assert(r.status === 200, `login ${email} (${r.status})`); return cookieOf(r) }
async function call(path: string, body: unknown, cookie?: string, method = 'POST'): Promise<HttpResult> { const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, ...(method === 'DELETE' ? {} : { body: JSON.stringify(body) }) }); const text = await r.text(); let json: any = null; try { json = JSON.parse(text) } catch {} return { status: r.status, json, text: text.slice(0, 300) } }

async function makeProject(tag: string, managerId: string, supplierId: string, invoiceAmount?: string, withPlan = false) {
  const id = `${RUN}-${tag}`, contact = `${id}-contact`, contract = `${id}-contract`
  await root.contact.create({ data: { id: contact, type: 'company', companyName: `C54 RT ${tag}`, updatedAt: now } })
  await root.contract.create({ data: { id: contract, number: `C54RT-${id}`, contactId: contact, title: `C54 RT ${tag}`, amount: invoiceAmount ?? '0.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id, externalNumber: `C54RT-${id}`, name: `C54 RT ${tag}`, contractId: contract, contactId: contact, contractAmount: invoiceAmount ?? '0.00', managerId, updatedAt: now } })
  if (!invoiceAmount) return { id, invoice: '', planId: '' }
  const invoice = `${id}-invoice`, planId = `${id}-plan`
  await root.invoice.create({ data: { id: invoice, number: `C54RT-INV-${id}`, projectId: id, supplierId, totalAmount: invoiceAmount, status: 'approved', updatedAt: now } })
  const row = await root.invoice.findUniqueOrThrow({ where: { id: invoice } })
  await root.approvalRequest.create({ data: { id: `${id}-approval`, type: 'payment', entityId: invoice, status: 'approved', amount: invoiceAmount, paymentFingerprint: await currentPaymentFingerprint(root as any, row), requestedBy: managerId, decidedBy: managerId, decidedAt: now } })
  if (withPlan) await root.cashFlowPayment.create({ data: { id: planId, date: now, amount: invoiceAmount, type: 'expense', counterpartyId: supplierId, projectId: id, invoiceId: invoice, description: 'C54 RT planned payment', status: 'planned', updatedAt: now } })
  return { id, invoice, planId }
}

async function countAdvisoryWaiters() {
  const rows = await root.$queryRaw<Array<{ n: number }>>`
    SELECT count(*)::int AS n FROM pg_locks l JOIN pg_stat_activity a ON a.pid=l.pid
    WHERE l.locktype='advisory' AND NOT l.granted AND a.datname=current_database()`
  return rows[0]?.n ?? 0
}
async function waitFor(check: () => Promise<boolean>, timeoutMs: number, label: string) {
  const t0 = Date.now()
  while (Date.now() - t0 < timeoutMs) { if (await check()) return; await sleep(40) }
  throw new Error(`C54_RT_HTTP_TIMEOUT: ${label}`)
}

/**
 * Deterministically order two finance requests: a separate transaction holds U0
 * (pg_advisory_xact_lock crm-user-administration). The first request is started
 * and observed waiting on U0 before the second is even sent; after the second is
 * observed queued too, the gate is released. PostgreSQL grants U0 FIFO, so the
 * first requester always wins the serialization point.
 */
async function withOrderedGate<T>(label: string, first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> {
  const gate = new PrismaClient()
  let acquiredResolve!: () => void
  const acquired = new Promise<void>(r => { acquiredResolve = r })
  let release!: () => void
  const held = new Promise<void>(r => { release = r })
  const gateTx = gate.$transaction(async tx => {
    await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(hashtext('crm-user-administration'))`
    acquiredResolve()
    await held
  }, { timeout: 30000, maxWait: 10000 })
  gateTx.catch(() => undefined)
  let firstPromise: Promise<T> | null = null
  let secondPromise: Promise<T> | null = null
  try {
    await Promise.race([acquired, sleep(5000).then(() => { throw new Error('C54_RT_HTTP_TIMEOUT: gate U0 not acquired') })])
    assert(await countAdvisoryWaiters() === 0, 'gate: no advisory waiters before the first request')
    firstPromise = first()
    await waitFor(async () => (await countAdvisoryWaiters()) === 1, 8000, `${label}: first request queued at U0`)
    secondPromise = second()
    await waitFor(async () => (await countAdvisoryWaiters()) === 2, 8000, `${label}: second request queued behind the first at U0`)
    console.log(`C54_RT09_CONTROLLED_LOCK_QUEUE ${label} waitersBeforeSecond=1 waitersAfterSecond=2 fifo=U0`)
    release()
    return await Promise.all([firstPromise, secondPromise])
  } finally {
    release()
    await Promise.allSettled([firstPromise, secondPromise])
    await gateTx.catch(() => undefined)
    await gate.$disconnect().catch(() => undefined)
  }
}

async function main() {
  console.log(`FIN_C54_RT_HTTP START ${RUN}`)
  const admin = await root.user.findUniqueOrThrow({ where: { email: 'admin@local' } }), cookie = await login('admin@local', 'admin123')
  const dirEmail = `${RUN}-dir@local`, dirPass = 'Temp-c54rt-dir-123!', dirId = `${RUN}-dir`, dirRole = await root.role.findUniqueOrThrow({ where: { code: 'director' } })
  await root.user.create({ data: { id: dirId, email: dirEmail, name: 'C54 RT director', passwordHash: await hashPassword(dirPass), updatedAt: now } })
  await root.userRole.create({ data: { userId: dirId, roleId: dirRole.id } })
  const directorCookie = await login(dirEmail, dirPass)
  async function approvedAdvanceHttp(projectId: string, counterpartyId: string, amount: number, description?: string) {
    const req = await call('/api/approvals', { type: 'supplier_advance', projectId, counterpartyId, amount, ...(description !== undefined ? { description } : {}) }, cookie)
    assert(req.status === 201 && req.json?.data?.id, `approval request201 got ${req.status} ${req.text}`)
    const dec = await call(`/api/approvals/${req.json.data.id}/decide`, { decision: 'approved', comment: 'C54 RT approval' }, directorCookie)
    assert(dec.status === 200 && dec.json?.data?.status === 'approved', `approval decide200 got ${dec.status} ${dec.text}`)
    return req.json.data.id as string
  }
  const supplierId = `${RUN}-supplier`
  await root.counterparty.create({ data: { id: supplierId, name: 'C54 RT supplier', type: 'supplier', updatedAt: now } })
  // Prefer an existing active expense category from seed; create one only if missing.
  if (!await root.category.findFirst({ where: { type: 'expense', isActive: true } })) await root.category.create({ data: { id: `${RUN}-expense`, name: 'C54 RT expense', type: 'expense', isActive: true, updatedAt: now } })

  // ── RT04: invoice pay replay must not repeat the async payment notification ──
  const p = await makeProject('rt04', admin.id, supplierId, '100000.00', true)
  const payPath = `/api/invoices/${p.invoice}/pay`
  const payKey = `${RUN}-rt04-pay-key`, payBody = { amount: 40000, idempotencyKey: payKey, description: 'C54 RT04 partial pay' }
  const notifWhere = { type: 'payment', link: `/projects/${p.id}` }
  const first = await call(payPath, payBody, cookie)
  assert(first.status === 200, `RT04 first pay 200 got ${first.status} ${first.text}`)
  assert(first.json?.data?.replay === false, 'RT04 first pay replay=false')
  const originalPaymentId = String(first.json?.data?.payment?.id || '')
  const originalTxId = String(first.json?.data?.transaction?.id || '')
  assert(originalPaymentId.length > 0 && originalTxId.length > 0, 'RT04 first pay returns paymentId and transactionId')
  let notifCount = 0
  const t0 = Date.now()
  while (Date.now() - t0 < 15000) {
    notifCount = await root.notification.count({ where: notifWhere })
    if (notifCount > 0) break
    await sleep(200)
  }
  assert(notifCount > 0, 'RT04 first payment notification created by async side-effect')
  await sleep(1000)
  const notificationsBeforeReplay = await root.notification.count({ where: notifWhere })
  const newestBefore = await root.notification.findFirst({ where: notifWhere, orderBy: { createdAt: 'desc' }, select: { id: true } })
  const replay = await call(payPath, payBody, cookie)
  assert(replay.status === 200 && replay.json?.data?.replay === true, `RT04 replay=true got ${replay.status} ${replay.text}`)
  const replayPaymentId = String(replay.json?.data?.payment?.id || '')
  const replayTxId = String(replay.json?.data?.transaction?.id || '')
  assert(replayPaymentId === originalPaymentId && replayTxId === originalTxId, 'RT04 replay returns original paymentId/transactionId')
  assert(replay.json?.data?.updatedInvoice?.id === p.invoice, 'RT04 replay returns saved invoice state')
  await sleep(3000)
  const notificationsAfterReplay = await root.notification.count({ where: notifWhere })
  const newestAfter = await root.notification.findFirst({ where: notifWhere, orderBy: { createdAt: 'desc' }, select: { id: true } })
  assert(notificationsAfterReplay === notificationsBeforeReplay && newestAfter?.id === newestBefore?.id, `RT04 replay added no notification (before=${notificationsBeforeReplay} after=${notificationsAfterReplay})`)
  assert(await root.transaction.count({ where: { invoiceId: p.invoice, source: 'invoice_payment' } }) === 1, 'RT04 replay created no second Transaction')
  assert(await root.financialCommand.count({ where: { commandType: 'INVOICE_PAYMENT', projectId: p.id } }) === 1, 'RT04 replay kept one INVOICE_PAYMENT command')
  console.log(`C54_RT04_REPLAY_NOTIFY_NO_REPEAT_PASS replay=true originalPaymentId=${originalPaymentId} replayPaymentId=${replayPaymentId} notificationsBefore=${notificationsBeforeReplay} notificationsAfter=${notificationsAfterReplay} quietMs=3000`)

  // ── RT07: project with a credit cannot be deleted; advance in an already deleted project is denied ──
  const advResp = await call('/api/finance-supplier-advances', { projectId: p.id, counterpartyId: supplierId, amount: 50000, idempotencyKey: `${RUN}-rt07-advance-key`, description: 'C54 RT07/08 advance', approvalId: await approvedAdvanceHttp(p.id, supplierId, 50000, 'C54 RT07/08 advance') }, cookie)
  assert(advResp.status === 201 && advResp.json?.data?.creditId, `RT07 HTTP advance 201 got ${advResp.status} ${advResp.text}`)
  const creditId = String(advResp.json.data.creditId)
  const creditBefore = await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })
  const delWithCredit = await call(`/api/projects/${p.id}`, undefined, cookie, 'DELETE')
  assert(delWithCredit.status === 409, `RT07 DELETE project with credit 409 got ${delWithCredit.status} ${delWithCredit.text}`)
  const pAfterDelete = await root.project.findUniqueOrThrow({ where: { id: p.id } })
  assert(pAfterDelete.deletedAt === null && (await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === creditBefore.remainingKopecks, 'RT07 DELETE 409 leaves project active and credit unchanged')
  console.log(`C54_RT07_HTTP_DELETE_PROJECT_WITH_CREDIT_409_PASS creditRemainingKopecks=${creditBefore.remainingKopecks}`)
  const empty = await makeProject('rt07-empty', admin.id, supplierId)
  const delEmpty = await call(`/api/projects/${empty.id}`, undefined, cookie, 'DELETE')
  assert(delEmpty.status === 200 && (await root.project.findUniqueOrThrow({ where: { id: empty.id } })).deletedAt !== null, `RT07 domain softDelete of empty project 200 got ${delEmpty.status} ${delEmpty.text}`)
  const advDeleted = await call('/api/finance-supplier-advances', { projectId: empty.id, counterpartyId: supplierId, amount: 1000, idempotencyKey: `${RUN}-rt07-deleted-advance-key`, description: 'C54 RT07 deleted project', approvalId: 'not-issued-for-deleted-project' }, cookie)
  assert(advDeleted.status === 404, `RT07 advance in deleted project 404 got ${advDeleted.status} ${advDeleted.text}`)
  assert(await root.transaction.count({ where: { projectId: empty.id } }) === 0 && await root.financeCredit.count({ where: { projectId: empty.id } }) === 0 && await root.financialCommand.count({ where: { projectId: empty.id } }) === 0, 'RT07 deleted-project denial created no rows')
  assert((await root.project.findUniqueOrThrow({ where: { id: empty.id } })).deletedAt !== null, 'RT07 deleted project remains deleted')
  console.log('C54_RT07_HTTP_ADVANCE_IN_ALREADY_DELETED_PROJECT_DENIED_PASS status=404 rows=0')

  // ── RT08: credit of project A cannot offset an approved invoice (same supplier) of project B ──
  const other = await makeProject('rt08-other', admin.id, supplierId, '80000.00')
  const offsetPath = `/api/finance-credits/${creditId}/offset-invoice`
  const inter = await call(offsetPath, { invoiceId: other.invoice, amount: 1000, idempotencyKey: `${RUN}-rt08-interproject-key`, description: 'C54 RT08 wrong project' }, cookie)
  assert(inter.status === 403, `RT08 interproject offset 403 got ${inter.status} ${inter.text}`)
  const creditAfterInter = await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } }), otherInv = await root.invoice.findUniqueOrThrow({ where: { id: other.invoice } })
  assert(creditAfterInter.remainingKopecks === creditBefore.remainingKopecks && await root.financeCreditMovement.count({ where: { creditId } }) === 0, 'RT08 interproject denial leaves credit/movements unchanged')
  assert(otherInv.paidAt === null && await root.transaction.count({ where: { projectId: other.id } }) === 0, 'RT08 interproject denial created no cash/paid invoice')
  console.log('C54_RT08_HTTP_INTERPROJECT_OFFSET_DENIED_PASS status=403 creditUnchanged=true movements=0')
  const own = await call(offsetPath, { invoiceId: p.invoice, amount: 1000, idempotencyKey: `${RUN}-rt08-ownproject-key`, description: 'C54 RT08 own project positive control' }, cookie)
  assert(own.status === 201, `RT08 own-project offset positive control 201 got ${own.status} ${own.text}`)
  assert((await root.financeCredit.findUniqueOrThrow({ where: { id: creditId } })).remainingKopecks === creditBefore.remainingKopecks - 100_000n, 'RT08 own-project positive control reduces credit')
  console.log('C54_RT08_HTTP_OWN_PROJECT_OFFSET_POSITIVE_CONTROL_PASS')

  // ── RT09A/B: controlled lock order, both orders forced deterministically ──
  for (const [tag, firstKind] of [['rt09a', 'direct'], ['rt09b', 'offset']] as const) {
    const f = await makeProject(tag, admin.id, supplierId, '100000.00', true)
    const adv = await call('/api/finance-supplier-advances', { projectId: f.id, counterpartyId: supplierId, amount: 100000, idempotencyKey: `${RUN}-${tag}-advance-key`, description: `C54 ${tag} race advance`, approvalId: await approvedAdvanceHttp(f.id, supplierId, 100000, `C54 ${tag} race advance`) }, cookie)
    assert(adv.status === 201 && adv.json?.data?.creditId, `${tag} advance 201 got ${adv.status} ${adv.text}`)
    const raceCreditId = String(adv.json.data.creditId), racePayPath = `/api/invoices/${f.invoice}/pay`, raceOffsetPath = `/api/finance-credits/${raceCreditId}/offset-invoice`
    const directKey = `${RUN}-${tag}-direct-first-key`, offsetKey = `${RUN}-${tag}-offset-first-key`
    const directBody = { amount: 60000, idempotencyKey: directKey, description: `C54 ${tag} direct60` }
    const offsetBody = { invoiceId: f.invoice, amount: 60000, idempotencyKey: offsetKey, description: `C54 ${tag} offset60` }
    const runDirect = () => call(racePayPath, directBody, cookie)
    const runOffset = () => call(raceOffsetPath, offsetBody, cookie)
    const [firstRes, secondRes] = firstKind === 'direct'
      ? await withOrderedGate(tag, runDirect, runOffset)
      : await withOrderedGate(tag, runOffset, runDirect)
    const win = firstRes, lose = secondRes
    assert(win.status === (firstKind === 'direct' ? 200 : 201), `${tag} winner ${firstKind} expected ${firstKind === 'direct' ? 200 : 201} got ${win.status} ${win.text}`)
    assert(lose.status === (firstKind === 'direct' ? 409 : 400), `${tag} loser expected ${firstKind === 'direct' ? 409 : 400} got ${lose.status} ${lose.text}`)
    const directRows = await root.transaction.findMany({ where: { invoiceId: f.invoice, source: 'invoice_payment', type: 'expense', status: 'confirmed', deletedAt: null }, select: { amount: true } })
    const directSum = directRows.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0)
    const offAgg0 = await root.financeCreditMovement.aggregate({ where: { targetInvoiceId: f.invoice, targetType: 'INVOICE', kind: 'OFFSET' }, _sum: { amountKopecks: true } })
    const offsetSum0 = Number(offAgg0._sum.amountKopecks ?? 0n)
    const creditMid = await root.financeCredit.findUniqueOrThrow({ where: { id: raceCreditId } }), invMid = await root.invoice.findUniqueOrThrow({ where: { id: f.invoice } }), planMid = await root.cashFlowPayment.findUniqueOrThrow({ where: { id: f.planId } })
    assert(directSum + offsetSum0 === 6_000_000, `${tag} after winner coverage is exactly 60000 (direct=${directSum}, offset=${offsetSum0})`)
    assert(firstKind === 'direct' ? (directRows.length === 1 && directSum === 6_000_000 && offsetSum0 === 0 && Number(creditMid.remainingKopecks) === 10_000_000) : (directRows.length === 0 && offsetSum0 === 6_000_000 && Number(creditMid.remainingKopecks) === 4_000_000), `${tag} winner state matches forced order`)
    assert(invMid.paidAt === null && planMid.status === 'planned' && planMid.amount.toString() === '40000', `${tag} mid-state invoice owes 40000, plan remaining 40000`)
    assert(await root.costEvent.count({ where: { projectId: f.id } }) === 0, `${tag} no CostEvent from cash/offset`)
    const losingKey = firstKind === 'direct' ? `supplier-credit-offset:${raceCreditId}:${offsetKey}` : `invoice-payment:${f.invoice}:${directKey}`
    assert(await root.financialCommand.count({ where: { idempotencyKey: losingKey } }) === 0, `${tag} losing request persisted no command (full rollback)`)
    // Finish the remaining 40000 through the other mechanism: total coverage must be exactly 100000, never more.
    const finishKey = `${RUN}-${tag}-finish-key`
    const finish = firstKind === 'direct'
      ? await call(raceOffsetPath, { invoiceId: f.invoice, amount: 40000, idempotencyKey: finishKey, description: `C54 ${tag} finish offset40` }, cookie)
      : await call(racePayPath, { amount: 40000, idempotencyKey: finishKey, description: `C54 ${tag} finish direct40` }, cookie)
    assert(finish.status === (firstKind === 'direct' ? 201 : 200), `${tag} finish via other mechanism got ${finish.status} ${finish.text}`)
    const directRowsEnd = await root.transaction.findMany({ where: { invoiceId: f.invoice, source: 'invoice_payment', type: 'expense', status: 'confirmed', deletedAt: null }, select: { amount: true } })
    const directEnd = directRowsEnd.reduce((s, r) => s + Math.round(Number(r.amount) * 100), 0)
    const offAggEnd = await root.financeCreditMovement.aggregate({ where: { targetInvoiceId: f.invoice, targetType: 'INVOICE', kind: 'OFFSET' }, _sum: { amountKopecks: true } })
    const offsetEnd = Number(offAggEnd._sum.amountKopecks ?? 0n)
    const creditEnd = await root.financeCredit.findUniqueOrThrow({ where: { id: raceCreditId } }), invEnd = await root.invoice.findUniqueOrThrow({ where: { id: f.invoice } }), planEnd = await root.cashFlowPayment.findUniqueOrThrow({ where: { id: f.planId } })
    assert(directEnd + offsetEnd === 10_000_000, `${tag} final coverage exactly 100000 (direct=${directEnd}, offset=${offsetEnd})`)
    assert(invEnd.paidAt !== null && planEnd.status === 'paid' && planEnd.amount.toString() === '100000', `${tag} final invoice paid and plan amount=settled total 100000`)
    assert(await root.costEvent.count({ where: { projectId: f.id } }) === 0, `${tag} final no CostEvent`)
    assert(firstKind === 'direct' ? (directEnd === 6_000_000 && offsetEnd === 4_000_000 && Number(creditEnd.remainingKopecks) === 6_000_000 && directRowsEnd.length === 1) : (directEnd === 4_000_000 && offsetEnd === 6_000_000 && Number(creditEnd.remainingKopecks) === 4_000_000 && directRowsEnd.length === 1), `${tag} final cash/credit exactly match the forced order`)
    console.log(`${tag === 'rt09a' ? 'C54_RT09A_DIRECT_FIRST' : 'C54_RT09B_OFFSET_FIRST'}_CONTROLLED_LOCK_ORDER_PASS winner=${firstKind} winnerStatus=${win.status} loserStatus=${lose.status} midCoverageKopecks=6000000 finalCoverageKopecks=10000000 directCashKopecks=${directEnd} offsetAppliedKopecks=${offsetEnd} creditRemainingKopecks=${creditEnd.remainingKopecks} costEvents=0`)
  }
  console.log('FIN_C54_RT_HTTP PASS')
}
main().catch(e => { console.error('FIN_C54_RT_HTTP FAIL', e?.stack || e); process.exitCode = 1 }).finally(async () => { try { await root.$disconnect() } catch {} try { await disconnectPrisma() } catch {} })
