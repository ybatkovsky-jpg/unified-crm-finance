import { PrismaClient } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { initializeInventoryValuation } from '@/lib/db/inventory-valuation'
import { disconnectPrisma } from '@/lib/db/prisma'
import { productionContext } from '@/lib/db/production-history'
import { warehouse } from '@/lib/db/warehouse'
import { hashPassword } from '@/lib/auth/password'
import { acceptanceActs } from '@/lib/db/acceptance-act'
import { financeRecognition } from '@/lib/db/finance-recognition'
import { projectPayments } from '@/lib/db/project-payments'

const root = new PrismaClient(process.env.HTTP_SMOKE_ADMIN_DATABASE_URL ? { datasources: { db: { url: process.env.HTTP_SMOKE_ADMIN_DATABASE_URL } } } : undefined)
const baseUrl = (process.env.HTTP_SMOKE_BASE_URL || 'http://127.0.0.1:3187').replace(/\/$/, '')
const RUN = process.env.HTTP_SMOKE_RUN || `b3c-${Date.now()}`
const now = new Date()
const M = 1_000_000n
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(`B3_CANCEL_HTTP_ASSERT: ${m}`) }
async function readJson(response: Response) {
  const text = await response.text()
  try { return JSON.parse(text) } catch { return { raw: text.slice(0, 500) } }
}
function sessionCookie(headers: Headers) {
  const raw = (headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [headers.get('set-cookie') || '']
  const cookie = raw.flatMap(value => value.split(/,(?=\s*pro_session=)/)).find(value => value.trim().startsWith('pro_session='))
  assert(cookie, 'login returns pro_session cookie')
  return cookie.split(';')[0].trim()
}

async function main() {
  const admin = await root.user.findUniqueOrThrow({
    where: { email: 'admin@local' },
    include: { UserRole: { select: { Role: { select: { code: true } } } } },
  })
  assert(admin.UserRole.some(row => row.Role.code === 'admin'), 'seeded admin has admin DB role')
  const actor: any = { id: admin.id, email: admin.email, name: admin.name, roleCodes: ['admin'], isActive: true }
  const login = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'admin@local', password: 'admin123' }),
  })
  assert(login.status === 200, `real HTTP login succeeds (${login.status})`)
  const cookie = sessionCookie(login.headers)
  console.log('B3_CANCEL_HTTP_LOGIN_OK')

  const contactId = `${RUN}-contact`, contractId = `${RUN}-contract`, projectId = `${RUN}-project`
  await root.contact.create({ data: { id: contactId, type: 'company', companyName: 'B3 cancel customer', updatedAt: now } })
  await root.contract.create({ data: { id: contractId, number: `B3C-${RUN}`, contactId, title: 'B3 cancel', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: projectId, externalNumber: `B3C-${RUN}`, name: 'B3 cancel verify', contractId, contactId, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const bomId = `${RUN}-bom`
  await root.bOM.create({ data: { id: bomId, projectId, status: 'draft', updatedAt: now } })
  let rowNumber = 0
  async function addMaterial(tag: string, openingValueKopecks = 400_000n) {
    const partId = `${RUN}-${tag}-part`, stockId = `${RUN}-${tag}-stock`, article = `B3C-${RUN}-${tag}`.slice(0, 80), name = `B3 cancel material ${RUN} ${tag}`.slice(0, 120)
    await root.bOMItem.create({ data: { id: partId, bomId, rowNumber: ++rowNumber, name, article, quantity: 4, unit: 'шт', price: 999, isFromWarehouse: true, updatedAt: now } })
    await root.warehouseItem.create({ data: { id: stockId, name, article, unit: 'шт', quantity: 4, reservedQty: 0, availableQty: 4, updatedAt: now } })
    await root.$transaction(tx => initializeInventoryValuation(tx as any, { warehouseItemId: stockId, actorId: actor.id, entryKey: `${RUN}-${tag}-opening`, quantityMicros: 4n * M, valueKopecks: openingValueKopecks, businessDate: now }))
    return { partId, stockId }
  }
  async function addProduction(tag: string, item?: { partId: string }) {
    const id = `${RUN}-${tag}-prod`
    await root.$transaction(async tx => {
      await productionContext(tx as any, actor.id, 'create')
      await tx.production.create({ data: { id, projectId, title: `B3 cancel ${tag}`, status: item ? 'planning' : 'active', materialMode: 'our_materials', materialsReceivedAt: now, progress: 0, updatedAt: now } })
      if (item) {
        await tx.productionMaterialAllocation.create({ data: { productionId: id, bomItemId: item.partId, quantityMicros: 4n * M, createdBy: actor.id, updatedBy: actor.id } })
        await productionContext(tx as any, actor.id, 'update')
        await tx.production.update({ where: { id }, data: { status: 'active', updatedAt: now } })
      }
    })
    return id
  }
  async function reserve(prodId: string, item: { partId: string; stockId: string }, qty: number) {
    const reservationId = randomUUID()
    await root.$transaction(async tx => {
      await tx.warehouseReservation.create({ data: { id: reservationId, warehouseItemId: item.stockId, bomItemId: item.partId, projectId, productionId: prodId, source: 'production', quantity: qty, remaining: 0, createdBy: actor.id, reason: 'B3 cancel smoke reserve' } })
      await warehouse.applyTransaction(item.stockId, { type: 'reserve', quantity: qty, bomItemId: item.partId, reservationId, notes: 'B3 cancel smoke reserve' }, tx as any)
      await tx.warehouseReservation.update({ where: { id: reservationId }, data: { remaining: qty } })
    })
    return reservationId
  }
  async function issueHttp(prodId: string, item: { partId: string; stockId: string }, qty: number, key: string) {
    const response = await fetch(`${baseUrl}/api/warehouse/${item.stockId}/transactions`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': key },
      body: JSON.stringify({ type: 'out', quantity: qty, bomItemId: item.partId, productionId: prodId, notes: 'B3 cancel HTTP issue' }),
    })
    return { response, body: await readJson(response) }
  }
  async function cancelHttp(prodId: string, key: string) {
    const response = await fetch(`${baseUrl}/api/productions/${prodId}/cancel`, {
      method: 'POST', headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ reason: 'FIN-B3 cancel smoke', idempotencyKey: key }),
    })
    return { response, body: await readJson(response) }
  }
  async function wipCount(prodId: string) {
    return root.workshopWipMovement.count({ where: { productionId: prodId } })
  }

  // WIP-16/17 order transfer -> cancel: positive WIP blocks cancellation.
  const matA = await addMaterial('a')
  const prodA = await addProduction('a', matA)
  await reserve(prodA, matA, 2)
  // Use a production reservation without input.reservationId; warehouse links it by productionId/bomItemId and consumes own reservation rows.
  const issueA = await issueHttp(prodA, matA, 1, `${RUN}-A-issue-0001`)
  assert(issueA.response.status === 201 && await wipCount(prodA) === 1, `HTTP issue creates WIP (${issueA.response.status})`)
  const cancelA = await cancelHttp(prodA, `${RUN}-A-cancel-0001`)
  assert(cancelA.response.status === 409 && String(cancelA.body?.message || '').includes('НЗП'), 'HTTP cancel with positive WIP is rejected')
  assert((await root.production.findUniqueOrThrow({ where: { id: prodA } })).status === 'active' && await wipCount(prodA) === 1, 'blocked cancel leaves production active and WIP intact')
  console.log('WIP16_POSITIVE_WIP_CANCEL_BLOCKED_PASS')
  console.log('WIP17_TRANSFER_THEN_CANCEL_PASS')

  // WIP-16 zero WIP cancel allowed.
  const prodZero = await addProduction('zero')
  const cancelZero = await cancelHttp(prodZero, `${RUN}-zero-cancel-0001`)
  assert(cancelZero.response.status === 200 && cancelZero.body?.status === 'cancelled' && await wipCount(prodZero) === 0, 'HTTP cancel with zero WIP is allowed')
  console.log('WIP16_ZERO_WIP_CANCEL_ALLOWED_PASS')

  // WIP-16 zero-value WIP with positive quantity must still block cancellation.
  const matE = await addMaterial('e', 0n)
  const prodE = await addProduction('e', matE)
  await reserve(prodE, matE, 2)
  const issueE = await issueHttp(prodE, matE, 1, `${RUN}-E-zero-value-issue-0001`)
  assert(issueE.response.status === 201 && await wipCount(prodE) === 1, 'HTTP zero-value material issue creates WIP with positive quantity')
  const wipE = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: prodE } })
  assert(wipE.quantityMicros === M && wipE.valueKopecks === 0n, 'zero-value WIP has positive quantity and zero value')
  const cancelE = await cancelHttp(prodE, `${RUN}-E-zero-value-cancel-0001`)
  assert(cancelE.response.status === 409 && String(cancelE.body?.message || '').includes('НЗП'), 'HTTP cancel is blocked by zero-value WIP when quantity is positive')
  assert((await root.production.findUniqueOrThrow({ where: { id: prodE } })).status === 'active' && await wipCount(prodE) === 1, 'blocked zero-value WIP cancel leaves production active and WIP intact')
  console.log('WIP16_ZERO_VALUE_POSITIVE_QTY_CANCEL_BLOCKED_PASS')

  // WIP-17 order cancel -> transfer: cancelled production can never receive WIP.
  const matB = await addMaterial('b')
  const prodB = await addProduction('b', matB)
  await reserve(prodB, matB, 2)
  const cancelB = await cancelHttp(prodB, `${RUN}-B-cancel-0001`)
  assert(cancelB.response.status === 200, `zero-WIP production cancels before transfer (${cancelB.response.status})`)
  const valBBefore = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: matB.stockId } })
  const issueAfterCancel = await issueHttp(prodB, matB, 1, `${RUN}-B-issue-0001`)
  assert(issueAfterCancel.response.status >= 400 && issueAfterCancel.response.status !== 500, `transfer after cancel is rejected with domain error (${issueAfterCancel.response.status})`)
  const valBAfter = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: matB.stockId } })
  assert(valBAfter.quantityMicros === valBBefore.quantityMicros && valBAfter.valueKopecks === valBBefore.valueKopecks && await wipCount(prodB) === 0, 'transfer after cancel leaves valuation/WIP unchanged')
  console.log('WIP17_CANCEL_THEN_TRANSFER_PASS')

  // True concurrent cancel + transfer: exactly one side wins; WIP and production status stay consistent.
  const matC = await addMaterial('c')
  const prodC = await addProduction('c', matC)
  await reserve(prodC, matC, 2)
  const [issueRace, cancelRace] = await Promise.all([
    issueHttp(prodC, matC, 1, `${RUN}-C-issue-0001`),
    cancelHttp(prodC, `${RUN}-C-cancel-0001`),
  ])
  const issueOk = issueRace.response.status === 201, cancelOk = cancelRace.response.status === 200
  assert(issueOk !== cancelOk, `concurrent race has exactly one winner: issue=${issueRace.response.status}, cancel=${cancelRace.response.status}`)
  const prodCAfter = await root.production.findUniqueOrThrow({ where: { id: prodC } })
  if (issueOk) {
    assert(prodCAfter.status === 'active' && await wipCount(prodC) === 1 && cancelRace.response.status === 409, 'issue wins race: active production with one WIP row, cancel rejected')
  } else {
    assert(prodCAfter.status === 'cancelled' && await wipCount(prodC) === 0 && issueRace.response.status >= 400, 'cancel wins race: cancelled production with no WIP, issue rejected')
  }
  console.log(JSON.stringify({ raceWinner: issueOk ? 'transfer' : 'cancel', issueStatus: issueRace.response.status, cancelStatus: cancelRace.response.status }))
  console.log('WIP17_CONCURRENT_RACE_SAFE_PASS')

  // Second concurrent race with cancel already in flight first: exercise the opposite Production-lock winner.
  const matD = await addMaterial('d')
  const prodD = await addProduction('d', matD)
  await reserve(prodD, matD, 2)
  const cancelRaceD = cancelHttp(prodD, `${RUN}-D-cancel-0001`)
  await new Promise(resolve => setTimeout(resolve, 40))
  const issueRaceD = issueHttp(prodD, matD, 1, `${RUN}-D-issue-0001`)
  const [cancelD, issueD] = await Promise.all([cancelRaceD, issueRaceD])
  const issueOkD = issueD.response.status === 201, cancelOkD = cancelD.response.status === 200
  assert(issueOkD !== cancelOkD, `second concurrent race has exactly one winner: issue=${issueD.response.status}, cancel=${cancelD.response.status}`)
  const prodDAfter = await root.production.findUniqueOrThrow({ where: { id: prodD } })
  if (issueOkD) {
    assert(prodDAfter.status === 'active' && await wipCount(prodD) === 1 && cancelD.response.status === 409, 'second race issue winner: active production with one WIP row, cancel rejected')
  } else {
    assert(prodDAfter.status === 'cancelled' && await wipCount(prodD) === 0 && issueD.response.status >= 400, 'second race cancel winner: cancelled production with no WIP, issue rejected')
  }
  console.log(JSON.stringify({ secondRaceWinner: issueOkD ? 'transfer' : 'cancel', issueStatus: issueD.response.status, cancelStatus: cancelD.response.status }))
  console.log('WIP17_CONCURRENT_CANCEL_FIRST_RACE_SAFE_PASS')

  // FIN-B.4.6 real HTTP return + idempotency + consumption through the new outflow route.
  const b4mat = await addMaterial('b4-http')
  const b4prod = await addProduction('b4-http', b4mat)
  await reserve(b4prod, b4mat, 4)
  const b4issue = await issueHttp(b4prod, b4mat, 1, `${RUN}-B4HTTP-issue-0001`)
  assert(b4issue.response.status === 201, 'B4 HTTP issue creates source lot')
  const b4wip = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: b4prod, kind: 'ISSUE_TO_WORKSHOP' } })
  const b4returnKey = `${RUN}-B4HTTP-return-0001`
  const b4post = (kind: string, quantity: number, key: string, extra: Record<string, unknown> = {}) => fetch(`${baseUrl}/api/productions/${b4prod}/wip-outflows`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': key },
    body: JSON.stringify({ kind, sourceIssueMovementId: b4wip.id, quantity, ...extra }),
  })
  const b4return = await b4post('RETURN_TO_WAREHOUSE', 0.5, b4returnKey, { reason: 'B4 HTTP smoke return' })
  const b4returnBody: any = await b4return.json()
  assert(b4return.status === 200 && b4returnBody.data.replayed === false && b4returnBody.data.valueKopecks === '50000', `B4 HTTP return succeeds at original lot cost (${b4return.status} ${JSON.stringify(b4returnBody).slice(0, 240)})`)
  const b4replay = await b4post('RETURN_TO_WAREHOUSE', 0.5, b4returnKey, { reason: 'B4 HTTP smoke return' })
  const b4replayBody: any = await b4replay.json()
  assert(b4replay.status === 200 && b4replayBody.data.replayed === true && b4replayBody.data.movementId === b4returnBody.data.movementId, 'B4 HTTP same-key return replay returns original')
  const b4changed = await b4post('RETURN_TO_WAREHOUSE', 0.1, b4returnKey, { reason: 'B4 HTTP smoke return' })
  assert(b4changed.status === 409, 'B4 HTTP changed payload under same key rejected')
  const b4consume = await b4post('CONSUMPTION', 0.2, `${RUN}-B4HTTP-consume-0001`)
  const b4consumeBody: any = await b4consume.json()
  assert(b4consume.status === 200 && b4consumeBody.data.location === 'WIP' && b4consumeBody.data.valueKopecks === '20000', 'B4 HTTP unallocated consumption posts financial WIP without COGS')
  console.log('B46_REAL_HTTP_RETURN_REPLAY_CHANGED_CONSUMPTION_PASS')

  // SEC-102-02A: multi-lot FIFO consumption through the real route with limited LOGIN DB role.
  const ffMat = await addMaterial('b4-sec102-fifo')
  const ffProd = await addProduction('b4-sec102-fifo', ffMat)
  await reserve(ffProd, ffMat, 2)
  await issueHttp(ffProd, ffMat, 1, `${RUN}-SEC102FF-issue-0001`)
  await issueHttp(ffProd, ffMat, 1, `${RUN}-SEC102FF-issue-0002`)
  const ffResp = await fetch(`${baseUrl}/api/productions/${ffProd}/wip-outflows`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': `${RUN}-SEC102FF-consume-0001` },
    body: JSON.stringify({ kind: 'CONSUMPTION', warehouseItemId: ffMat.stockId, quantity: 1.5 }),
  })
  const ffBody: any = await ffResp.json()
  assert(ffResp.status === 200 && ffBody.data.movements.length === 2 && ffBody.data.valueKopecks === '150000' && ffBody.data.movements[0].valueKopecks === '100000' && ffBody.data.movements[1].valueKopecks === '50000', `SEC102A multi-lot FIFO real HTTP PASS via limited DB role (${ffResp.status})`)
  console.log('SEC102A_MULTILOT_FIFO_REAL_HTTP_LIMITED_ROLE_PASS')

  // WCR-15: B4 full consumption removes material WIP; concurrent/ordered cancel results stay consistent.
  const w15mat = await addMaterial('b4-wcr15')
  const w15prod = await addProduction('b4-wcr15', w15mat)
  await reserve(w15prod, w15mat, 2)
  await issueHttp(w15prod, w15mat, 1, `${RUN}-WCR15-a-issue-0001`)
  const w15wip = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: w15prod, kind: 'ISSUE_TO_WORKSHOP' } })
  const w15consume = (prodId: string, wipId: string, key: string) => fetch(`${baseUrl}/api/productions/${prodId}/wip-outflows`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': key },
    body: JSON.stringify({ kind: 'CONSUMPTION', sourceIssueMovementId: wipId, quantity: 1 }),
  })
  const [w15c, w15cancel] = await Promise.all([
    w15consume(w15prod, w15wip.id, `${RUN}-WCR15-a-consume-0001`),
    cancelHttp(w15prod, `${RUN}-WCR15-a-cancel-0001`),
  ])
  assert(w15c.status === 200, `WCR-15 concurrent B4 full consumption succeeds (${w15c.status})`)
  assert(w15cancel.response.status === 200 || w15cancel.response.status === 409, `WCR-15 concurrent cancel result allowed only 200/409 (${w15cancel.response.status})`)
  const w15lot = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: w15wip.id } })
  const w15p = await root.production.findUniqueOrThrow({ where: { id: w15prod } })
  assert(w15lot.remainingQuantityMicros === 0n && ((w15cancel.response.status === 200 && w15p.status === 'cancelled') || (w15cancel.response.status === 409 && w15p.status === 'active')), 'WCR-15 concurrent B4 consumption/cancel: lot zero; cancel success only after WIP zero, otherwise production active')
  console.log(`WCR15_CONCURRENT_B4_OUTFLOW_CANCEL_SAFE_PASS cancel=${w15cancel.response.status}`)
  const w15bmat = await addMaterial('b4-wcr15b')
  const w15bprod = await addProduction('b4-wcr15b', w15bmat)
  await reserve(w15bprod, w15bmat, 2)
  await issueHttp(w15bprod, w15bmat, 1, `${RUN}-WCR15-b-issue-0001`)
  const w15bwip = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: w15bprod, kind: 'ISSUE_TO_WORKSHOP' } })
  const w15bconsume = await w15consume(w15bprod, w15bwip.id, `${RUN}-WCR15-b-consume-0001`)
  assert(w15bconsume.status === 200, 'WCR-15 full B4 consumption finishes first')
  const w15bcancel = await cancelHttp(w15bprod, `${RUN}-WCR15-b-cancel-0001`)
  assert(w15bcancel.response.status === 200 && w15bcancel.body?.status === 'cancelled' && (await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: w15bwip.id } })).remainingQuantityMicros === 0n, 'WCR-15 outflow then cancel succeeds when WIP reaches zero')
  console.log('WCR15_OUTFLOW_THEN_CANCEL_ZERO_WIP_SUCCES_PASS')

  // WCR-35: physical material WIP zero, positive financial WIP remains; cancellation is allowed and does not erase cost recognition.
  const w35mat = await addMaterial('wcr35-fin-wip')
  const w35prod = await addProduction('wcr35-fin-wip', w35mat)
  await reserve(w35prod, w35mat, 4)
  await issueHttp(w35prod, w35mat, 1, `${RUN}-WCR35-issue-0001`)
  const w35wip = await root.workshopWipMovement.findFirstOrThrow({ where: { productionId: w35prod, kind: 'ISSUE_TO_WORKSHOP' } })
  const w35consume = await w15consume(w35prod, w35wip.id, `${RUN}-WCR35-consume-0001`)
  const w35cb: any = await w35consume.json()
  assert(w35consume.status === 200 && w35cb.data.valueKopecks === '100000', 'WCR-35 full positive-cost consumption succeeds')
  assert((await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: w35wip.id } })).remainingQuantityMicros === 0n, 'WCR-35 physical material WIP is zero')
  const w35rec = await root.costRecognition.findFirstOrThrow({ where: { costEventId: w35cb.data.costEventId, location: 'WIP' } })
  assert(w35rec.amountKopecks === 100000n, 'WCR-35 positive financial WIP recognition remains after full physical consumption')
  const w35cancel = await cancelHttp(w35prod, `${RUN}-WCR35-cancel-0001`)
  assert(w35cancel.response.status === 200 && w35cancel.body?.status === 'cancelled', 'WCR-35 cancellation allowed with zero physical WIP even when financial WIP positive')
  assert((await root.costRecognition.findUniqueOrThrow({ where: { id: w35rec.id } })).amountKopecks === 100000n, 'WCR-35 cancellation does not erase positive financial WIP recognition')
  console.log('WCR35_ZERO_PHYSICAL_WIP_POSITIVE_FINANCIAL_WIP_CANCEL_PRESERVES_FINANCIAL_WIP_PASS')

  // WCR-20 negative real-HTTP object/role-like requests: unknown production, wrong source production, wrong material, foreign approvedBy.
  const negBase = (prodId: string, body: any, key: string) => fetch(`${baseUrl}/api/productions/${prodId}/wip-outflows`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': key }, body: JSON.stringify(body),
  })
  const negUnknown = await negBase(`${RUN}-missing-production`, { kind: 'CONSUMPTION', sourceIssueMovementId: b4wip.id, quantity: 0.1 }, `${RUN}-WCR20-unknown-prod`)
  assert(negUnknown.status === 404, `WCR-20 unknown production rejected (${negUnknown.status})`)
  const negWrongSource = await negBase(b4prod, { kind: 'CONSUMPTION', sourceIssueMovementId: w15bwip.id, quantity: 0.1 }, `${RUN}-WCR20-wrong-source`)
  assert(negWrongSource.status === 404 || negWrongSource.status === 409, `WCR-20 source lot of another production rejected (${negWrongSource.status})`)
  const negWrongMaterial = await negBase(b4prod, { kind: 'CONSUMPTION', warehouseItemId: matA.stockId, quantity: 0.1 }, `${RUN}-WCR20-wrong-material`)
  assert(negWrongMaterial.status === 404 || negWrongMaterial.status === 409, `WCR-20 auto FIFO with foreign material rejected (${negWrongMaterial.status})`)
  const negApprovedBy = await negBase(b4prod, { kind: 'SCRAP', sourceIssueMovementId: b4wip.id, quantity: 0.1, reason: 'WCR-20 forged approver', approvedBy: 'someone-else' }, `${RUN}-WCR20-forged-approver`)
  assert(negApprovedBy.status === 400, `WCR-20 client-supplied foreign approvedBy rejected (${negApprovedBy.status})`)
  const negCount = await root.workshopWipOperation.count({ where: { idempotencyKey: { in: [`${RUN}-WCR20-unknown-prod`, `${RUN}-WCR20-wrong-source`, `${RUN}-WCR20-wrong-material`, `${RUN}-WCR20-forged-approver`] } } })
  assert(negCount === 0, 'WCR-20 rejected requests create no WIP operation')
  console.log('WCR20_REAL_HTTP_UNKNOWN_PRODUCTION_WRONG_SOURCE_MATERIAL_APPROVEDBY_REJECTED_PASS')

  // T14-19A: a real valid allocation from another project must not be usable for project A WIP.
  const foreignProjectId = `${RUN}-foreign-project`
  const foreignContractId = `${RUN}-foreign-contract`
  await root.contract.create({ data: { id: foreignContractId, number: `FOR-${RUN}`, contactId, title: 'Foreign project T14', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: foreignProjectId, externalNumber: `FOR-${RUN}`, name: 'Foreign project T14', contractId: foreignContractId, contactId, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const foreignAct = await acceptanceActs.create(foreignProjectId, {}, actor)
  const foreignOb = await financeRecognition.createObligation(foreignProjectId, { code: `OB-T14-FOREIGN-${RUN}`, amountKopecks: '10000000' }, actor)
  const foreignAlloc = await financeRecognition.createAllocation(foreignProjectId, { acceptanceActId: foreignAct.data.id, obligationId: foreignOb.id, amountKopecks: '10000000' }, actor)
  const t1419lotBefore = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: b4wip.id } })
  const t1419countsBefore = { operations: await root.workshopWipOperation.count(), movements: await root.workshopWipMovement.count(), commands: await root.financialCommand.count(), costs: await root.costEvent.count(), recs: await root.costRecognition.count(), allocations: await root.acceptanceAllocation.count() }
  const t1419resp = await fetch(`${baseUrl}/api/productions/${b4prod}/wip-outflows`, { method: 'POST', headers: { 'content-type': 'application/json', cookie, 'idempotency-key': `${RUN}-T14-19A-cross-project` }, body: JSON.stringify({ kind: 'CONSUMPTION', sourceIssueMovementId: b4wip.id, allocationId: foreignAlloc.id, quantity: 0.05 }) })
  const t1419countsAfter = { operations: await root.workshopWipOperation.count(), movements: await root.workshopWipMovement.count(), commands: await root.financialCommand.count(), costs: await root.costEvent.count(), recs: await root.costRecognition.count(), allocations: await root.acceptanceAllocation.count() }
  const t1419lotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: b4wip.id } })
  assert(t1419resp.status === 404 && JSON.stringify(t1419countsAfter) === JSON.stringify(t1419countsBefore) && t1419lotAfter.remainingQuantityMicros === t1419lotBefore.remainingQuantityMicros && t1419lotAfter.remainingValueKopecks === t1419lotBefore.remainingValueKopecks, `T14-19A real cross-project allocation rejected404 with no new operation/movement/cost/allocation and lot unchanged (${t1419resp.status})`)
  console.log('T14_19A_REAL_HTTP_CROSS_PROJECT_ALLOCATION_REJECTED_NO_CHANGE_PASS')

  // T07/WCR20: storekeeper may issue/consume but cannot approve SCRAP/WRITE_OFF (no canRecordFinance).
  const skEmail = `${RUN}-storekeeper@local`, skPass = 'Temp-storekeeper-123!'
  const skRole = await root.role.findUniqueOrThrow({ where: { code: 'storekeeper' } })
  const skId = `${RUN}-storekeeper`
  await root.user.create({ data: { id: skId, email: skEmail, name: 'WIP storekeeper', passwordHash: await hashPassword(skPass), updatedAt: now } })
  await root.userRole.create({ data: { userId: skId, roleId: skRole.id } })
  const skLogin = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: skEmail, password: skPass }) })
  assert(skLogin.status === 200, 'T07 storekeeper login succeeds')
  const skCookie = sessionCookie(skLogin.headers)
  const skPost = (body: any, key: string) => fetch(`${baseUrl}/api/productions/${b4prod}/wip-outflows`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: skCookie, 'idempotency-key': key }, body: JSON.stringify(body) })
  // FIN-C.2 T07: a user without finance authority cannot invoke performer settlement at all.
  const c2CountsBefore = { liabilities: await root.performerLiability.count(), ledger: await root.performerLiabilityLedger.count(), commands: await root.financialCommand.count() }
  const c2Denied = await fetch(`${baseUrl}/api/finance/performer-liabilities/${RUN}-not-authorized-probe/settle`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: skCookie, 'Idempotency-Key': `${RUN}-C2-T07-denied-settle` }, body: JSON.stringify({ amountKopecks: '100' }) })
  const c2CountsAfter = { liabilities: await root.performerLiability.count(), ledger: await root.performerLiabilityLedger.count(), commands: await root.financialCommand.count() }
  assert(c2Denied.status === 403 && JSON.stringify(c2CountsAfter) === JSON.stringify(c2CountsBefore), `C2-T07 unauthorized performer settlement denied403 with no liability/ledger/command change (${c2Denied.status})`)
  console.log('C2_T07_UNAUTHORIZED_PERFORMER_SETTLEMENT_HTTP_403_NO_ROWS_PASS')
  const skConsume = await skPost({ kind: 'CONSUMPTION', sourceIssueMovementId: b4wip.id, quantity: 0.05 }, `${RUN}-T07-storekeeper-consume-0001`)
  assert(skConsume.status === 200, `T07 storekeeper ordinary consumption allowed (${skConsume.status})`)
  for (const kind of ['SCRAP', 'WRITE_OFF']) {
    const denied = await skPost({ kind, sourceIssueMovementId: b4wip.id, quantity: 0.01, reason: 'T07 should be denied', approvedBy: skId }, `${RUN}-T07-storekeeper-${kind}-0001`)
    assert(denied.status === 403, `T07 storekeeper ${kind} denied without finance authority (${denied.status})`)
  }
  const t07OpCount = await root.workshopWipOperation.count({ where: { actorId: skId, kind: { in: ['SCRAP', 'WRITE_OFF'] } } })
  assert(t07OpCount === 0, 'T07 denied storekeeper scrap/write-off creates no operation')
  console.log('T07_STOREKEEPER_CONSUMPTION_ALLOWED_SCRAP_WRITEOFF_DENIED_PASS')

  // T05/WCR32: replay after revoking the actor access is rejected without register changes.
  const t05CountsBefore = { operations: await root.workshopWipOperation.count(), movements: await root.workshopWipMovement.count(), commands: await root.financialCommand.count(), costs: await root.costEvent.count() }
  const t05lotBefore = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: b4wip.id } })
  await root.user.update({ where: { id: skId }, data: { isActive: false } })
  const t05Replay = await skPost({ kind: 'CONSUMPTION', sourceIssueMovementId: b4wip.id, quantity: 0.05 }, `${RUN}-T07-storekeeper-consume-0001`)
  assert(t05Replay.status === 401 || t05Replay.status === 403, `T05 revoked actor replay rejected (${t05Replay.status})`)
  const t05CountsAfter = { operations: await root.workshopWipOperation.count(), movements: await root.workshopWipMovement.count(), commands: await root.financialCommand.count(), costs: await root.costEvent.count() }
  const t05lotAfter = await root.workshopWipLot.findUniqueOrThrow({ where: { sourceIssueMovementId: b4wip.id } })
  assert(JSON.stringify(t05CountsAfter) === JSON.stringify(t05CountsBefore) && t05lotAfter.remainingQuantityMicros === t05lotBefore.remainingQuantityMicros && t05lotAfter.remainingValueKopecks === t05lotBefore.remainingValueKopecks, 'T05 revoked replay leaves operation/movement/command/cost counts and lot unchanged')
  console.log('T05_WCR32_B4_REPLAY_AFTER_ACCESS_REVOKED_REJECTED_NO_REGISTER_CHANGE_PASS')

  // FINAL-01: valuation-preclaim replay must not bypass live object authorization.
  const matF = await addMaterial('f')
  const prodF = await addProduction('f', matF)
  await reserve(prodF, matF, 2)
  const keyFinal01 = `${RUN}-F-FINAL01-replay-0001`
  const issueF = await issueHttp(prodF, matF, 1, keyFinal01)
  assert(issueF.response.status === 201 && await wipCount(prodF) === 1, 'FINAL-01 initial issue succeeds and creates WIP')
  const snapshotFinal01 = {
    wip: await root.workshopWipMovement.count(),
    warehouseTransactions: await root.warehouseTransaction.count(),
    valuationLedgers: await root.inventoryValuationLedger.count(),
    commands: await root.financialCommand.count(),
    idempotency: await root.warehouseOperationIdempotency.count(),
    valuation: await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: matF.stockId } }),
  }
  await root.$transaction(async tx => {
    await productionContext(tx as any, actor.id, 'delete')
    await tx.production.update({ where: { id: prodF }, data: { deletedAt: new Date(), updatedAt: new Date() } })
  })
  const replayF = await issueHttp(prodF, matF, 1, keyFinal01)
  assert(replayF.response.status >= 400 && replayF.response.status !== 500, `FINAL-01 replay after project access loss is rejected with domain error (${replayF.response.status})`)
  const valuationAfterFinal01 = await root.inventoryValuation.findUniqueOrThrow({ where: { warehouseItemId: matF.stockId } })
  assert(await root.workshopWipMovement.count() === snapshotFinal01.wip
    && await root.warehouseTransaction.count() === snapshotFinal01.warehouseTransactions
    && await root.inventoryValuationLedger.count() === snapshotFinal01.valuationLedgers
    && await root.financialCommand.count() === snapshotFinal01.commands
    && await root.warehouseOperationIdempotency.count() === snapshotFinal01.idempotency, 'FINAL-01 rejected replay leaves every database count unchanged')
  assert(valuationAfterFinal01.quantityMicros === snapshotFinal01.valuation.quantityMicros
    && valuationAfterFinal01.valueKopecks === snapshotFinal01.valuation.valueKopecks
    && await wipCount(prodF) === 1, 'FINAL-01 rejected replay leaves valuation and original WIP unchanged')
  console.log('FINAL01_REPLAY_AFTER_PROJECT_ACCESS_REVOKED_REJECTED_NO_DB_CHANGE_PASS')
  // FIN-C.4 R05: real session/object-scope checks for new read-only receivable position endpoint.
  const c4Path = `${baseUrl}/api/projects/${projectId}/finance/receivable-position`
  const c4Admin = await fetch(c4Path, { headers: { cookie } }), c4AdminBody: any = await readJson(c4Admin)
  assert(c4Admin.status === 200 && c4AdminBody.data?.positionKind === 'CURRENT' && c4AdminBody.data?.earnedOverdueKopecks === null && typeof c4AdminBody.data?.contractualOverdueKopecks === 'string', `C4-R05 admin reads CURRENT receivable position; earned overdue null (status=${c4Admin.status} body=${JSON.stringify(c4AdminBody).slice(0, 500)})`)
  const c4Anon = await fetch(c4Path); assert(c4Anon.status === 401, `C4-R05 anonymous denied401 (${c4Anon.status})`)
  await root.user.update({ where: { id: skId }, data: { isActive: true } })
  const c4Forbidden = await fetch(c4Path, { headers: { cookie: skCookie } }); assert(c4Forbidden.status === 403, `C4-R05 storekeeper forbidden403 (${c4Forbidden.status})`)
  await root.user.update({ where: { id: skId }, data: { isActive: false } })
  const mgrEmail = `${RUN}-c4-mgr@local`, mgrPass = 'Temp-c4-manager-123!', mgrId = `${RUN}-c4-manager`
  const mgrRole = await root.role.findUniqueOrThrow({ where: { code: 'manager_designer' } })
  await root.user.create({ data: { id: mgrId, email: mgrEmail, name: 'C4 manager', passwordHash: await hashPassword(mgrPass), updatedAt: now } })
  await root.userRole.create({ data: { userId: mgrId, roleId: mgrRole.id } })
  const mgrLogin = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: mgrEmail, password: mgrPass }) })
  assert(mgrLogin.status === 200, 'C4-R05 limited manager login succeeds')
  const mgrCookie = sessionCookie(mgrLogin.headers), originalManager = (await root.project.findUniqueOrThrow({ where: { id: projectId } })).managerId
  try {
    const foreign = await fetch(c4Path, { headers: { cookie: mgrCookie } }); assert(foreign.status === 404, `C4-R05 limited manager foreign project hidden404 (${foreign.status})`)
    await root.project.update({ where: { id: projectId }, data: { managerId: mgrId } })
    const own = await fetch(c4Path, { headers: { cookie: mgrCookie } }), ownBody: any = await readJson(own)
    assert(own.status === 200 && ownBody.data?.projectId === projectId && ownBody.data?.positionKind === 'CURRENT', `C4-R05 limited manager own project readable200 (${own.status})`)
  } finally { await root.project.update({ where: { id: projectId }, data: { managerId: originalManager } }) }
  console.log('C4_R05_REAL_HTTP_ADMIN_ALLOWED_FOREIGN_FORBIDDEN_ANONYMOUS_PASS')

  // C4-R05 deferred FIN-C.3 markPaid HTTP: admin PATCH pays remaining bonus through shared cash-linked settlement.
  const hc = `${RUN}-c4-httpmark`, hcContact = `${hc}-contact`, hcContract = `${hc}-contract`
  await root.contact.create({ data: { id: hcContact, type: 'company', companyName: 'C4 markPaid HTTP', updatedAt: now } })
  await root.contract.create({ data: { id: hcContract, number: `C4H-${RUN}`, contactId: hcContact, title: 'C4 markPaid HTTP', amount: '100000.00', status: 'signed', signedAt: now, updatedAt: now } })
  await root.project.create({ data: { id: hc, externalNumber: `C4H-${RUN}`, name: 'C4 markPaid HTTP', contractId: hcContract, contactId: hcContact, contractAmount: '100000.00', managerId: actor.id, updatedAt: now } })
  const hcAct = await acceptanceActs.create(hc, {}, actor), hcOb = await financeRecognition.createObligation(hc, { code: `OB-${hc}`, amountKopecks: '10000000' }, actor)
  await financeRecognition.createAllocation(hc, { acceptanceActId: hcAct.data.id, obligationId: hcOb.id, amountKopecks: '10000000' }, actor)
  await acceptanceActs.sign(hcAct.data.id, {}, actor)
  const hcBonus = `${hc}-bonus`, hcStage = `${hc}-stage`, hcCat = `${hc}-payout-cat`
  await root.category.create({ data: { id: hcCat, name: 'C4 markPaid HTTP payout', type: 'expense', updatedAt: now } })
  await root.setting.upsert({ where: { key: 'finance.performerPayoutCategoryId' }, update: { value: hcCat }, create: { id: `${RUN}-c4-payout-setting`, key: 'finance.performerPayoutCategoryId', value: hcCat } })
  await root.designerBonus.create({ data: { id: hcBonus, projectId: hc, designerId: actor.id, percent: 0.05, amount: '5000.00', status: 'pending', updatedAt: now } })
  await root.projectPayment.create({ data: { id: hcStage, projectId: hc, paymentType: 'prepayment', plannedPercent: 1, plannedAmount: '100000.00', receivedAmount: '0.00', status: 'planned', updatedAt: now } })
  await projectPayments.recordPayment(hcStage, { amount: 100000, paymentMethod: 'bank', description: 'C4 markPaid HTTP earn/full payment' }, actor.id)
  const hcBefore = await root.performerLiability.findFirstOrThrow({ where: { costEvent: { projectId: hc, sourceType: 'DESIGNER_BONUS_EARNED' } } })
  assert(hcBefore.outstandingKopecks === 500000n, 'C4 HTTP markPaid fixture earned OPEN5000')
  const hcResp = await fetch(`${baseUrl}/api/designer-bonuses/${hcBonus}/mark-paid`, { method: 'PATCH', headers: { 'content-type': 'application/json', cookie }, body: '{}' })
  assert(hcResp.status === 200, `C4-R05 real HTTP markPaid succeeds (${hcResp.status})`)
  const hcLedger = await root.performerLiabilityLedger.findMany({ where: { liabilityId: hcBefore.id, kind: 'SETTLE' } }), hcCash = await root.transaction.findMany({ where: { projectId: hc, source: 'performer_payout' } })
  assert(hcLedger.length === 1 && !!hcLedger[0].cashTransactionId && hcCash.length === 1 && hcCash[0].id === hcLedger[0].cashTransactionId && hcCash[0].amount.toString() === '5000' && (await root.designerBonus.findUniqueOrThrow({ where: { id: hcBonus } })).status === 'paid' && await root.costEvent.count({ where: { projectId: hc, sourceType: 'DESIGNER_BONUS_EARNED' } }) === 1, 'C4 HTTP markPaid one linked cash5000, one accrual, bonus paid')
  console.log('C4_R05_REAL_HTTP_MARKPAID_CASH_LINKED_ONCE_PASS')
  console.log('FIN_B3_CANCEL_HTTP PASS')
}

main().catch(error => { console.error('FIN_B3_CANCEL_HTTP FAIL', error?.stack || error); process.exitCode = 1 }).finally(async () => {
  try { await root.$disconnect() } catch {}
  try { await disconnectPrisma() } catch {}
})
