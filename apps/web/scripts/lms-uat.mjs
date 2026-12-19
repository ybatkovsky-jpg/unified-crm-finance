import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'

const origin = process.env.LMS_TEST_ORIGIN
assert.equal(origin, 'http://127.0.0.1:3311')
const sample = JSON.parse(await readFile(new URL('../src/lib/learning/sales-draft.json', import.meta.url), 'utf8'))
const runId = randomUUID().slice(0, 8)
const password = randomUUID()
const email = 'lms-' + runId + '@example.invalid'
async function call(path, cookie, body, method = body ? 'POST' : 'GET') {
  const response = await fetch(origin + path, { method, headers: {
    ...(cookie ? { Cookie: cookie } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, body: body && JSON.stringify(body) })
  return { status: response.status, data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] }
}
const admin = await call('/api/auth/login', null, { email: 'admin@local', password: process.env.LMS_TEST_ADMIN_PASSWORD })
assert.equal(admin.status, 200)
const act = (cookie, body) => call('/api/learning', cookie, body)
const get = cookie => call('/api/learning', cookie)
assert.equal((await get()).status, 401)
const program = await act(admin.cookie, { action: 'create', program: { ...sample, code: 'uat-' + runId, cooldownMin: 0 } })
assert.equal(program.status, 201)
assert.equal((await act(admin.cookie, { action: 'publish', id: program.data.id })).status, 200)
console.log('PASS publish')
const employee = await call('/api/users', admin.cookie, { email, name: 'Учебный сотрудник ' + runId, password, roleCodes: ['manager_designer'] })
assert.equal(employee.status, 201)
const login = await call('/api/auth/login', null, { email, password })
assert.equal(login.status, 200)
const own = (await get(login.cookie)).data.assignments.find(a => a.programId === program.data.id)
assert.ok(own)
console.log('PASS assignment on create')
const replay = await Promise.all([1, 2, 3].map(() => act(admin.cookie, { action: 'assign', userId: employee.data.user.id })))
assert.ok(replay.every(r => r.status === 200 && r.data.count === 0))
assert.equal((await act(login.cookie, { action: 'create', program: sample })).status, 403)
assert.equal((await act(admin.cookie, { action: 'start', id: own.id })).status, 404)
console.log('PASS idempotency and authorization')
const taskPath = '/api/tasks/' + encodeURIComponent(own.taskId)
assert.equal((await call(taskPath, login.cookie, { status: 'done' }, 'PATCH')).status, 409)
assert.equal((await call(taskPath, login.cookie, undefined, 'DELETE')).status, 409)
assert.equal((await act(login.cookie, { action: 'start', id: own.id })).status, 409)
for (const material of own.materials) assert.equal((await act(login.cookie, { action: 'acknowledge', id: own.id, materialId: material.id })).status, 200)
console.log('PASS task locking and acknowledgement')
const attempt = (await act(login.cookie, { action: 'start', id: own.id })).data
assert.ok(attempt.id)
assert.equal(JSON.stringify(attempt).includes('correct'), false)
assert.equal((await act(login.cookie, { action: 'start', id: own.id })).data.id, attempt.id)
function answersFor(attempt, failCritical = false) {
  return Object.fromEntries(attempt.questions.map(q => {
    const source = sample.questions.find(item => item.id === q.id)
    const indexes = failCritical && q.id === 'sales-deal-4' ? [0] : source.correct
    return [q.id, indexes.map(index => q.options.indexOf(source.options[index]))]
  }))
}
const wrong = await act(login.cookie, { action: 'submit', id: own.id, attemptId: attempt.id, answers: answersFor(attempt, true) })
assert.equal(wrong.data.passed, false)
assert.equal((await get(login.cookie)).data.assignments.find(a => a.id === own.id).completedAt, null)
console.log('PASS failed critical question')
const retry = await act(login.cookie, { action: 'start', id: own.id })
const success = await act(login.cookie, { action: 'submit', id: own.id, attemptId: retry.data.id, answers: answersFor(retry.data) })
assert.equal(success.data.passed, true)
assert.ok((await get(login.cookie)).data.assignments.find(a => a.id === own.id).completedAt)
const tasks = await call('/api/tasks', login.cookie)
assert.equal(tasks.data.data.find(t => t.id === own.taskId).status, 'done')
assert.ok((await get(admin.cookie)).data.management.results.find(r => r.id === own.id && r.completedAt))
console.log('PASS successful retry, task completion and management visibility')
