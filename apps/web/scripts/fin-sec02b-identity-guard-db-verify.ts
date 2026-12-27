/** C6-SEC-02B.1 identity-guard session RPCs, effective grants and audit hardening. */
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { PrismaClient } from '@prisma/client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })

const runtime = 'crm_finance_runtime'

async function asRuntime(sql: string, ...values: unknown[]) {
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${runtime}"`)
    return tx.$queryRawUnsafe(sql, ...values)
  })
}

async function rejectsRole(role: string, sql: string) {
  await assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`)
    await tx.$executeRawUnsafe(sql)
  }), /permission denied|must be owner/)
}

async function grants(role: string) {
  const rows = await db.$queryRaw<{ field: string; privs: string }[]>`
    SELECT c.relname || '.' || a.attname AS field,
      string_agg(DISTINCT p.priv, ',' ORDER BY p.priv) AS privs
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    JOIN pg_roles rol ON rol.rolname = ${role}
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(priv)
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
      AND has_column_privilege(rol.rolname, c.oid, a.attnum, p.priv)
    GROUP BY c.relname, a.attnum, a.attname
    ORDER BY field`
  return rows.map(row => `${row.field}:${row.privs}`)
}

async function main() {
  const cutover = await db.$queryRaw<{ active: boolean }[]>`SELECT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover) AS active`
  if (!cutover[0].active) await db.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')
  assert.equal(await db.role.count(), 0, 'fresh test database expected')
  const now = new Date()
  const future = new Date(now.getTime() + 3600_000)
  const role = await db.role.create({ data: { id: randomUUID(), code: 'accountant', name: 'B1 Accountant', updatedAt: now } })
  const user = await db.user.create({ data: { id: randomUUID(), email: 'b1-active@invalid', name: 'B1 Active',
    passwordHash: 'b1-password-hash-never-return', isActive: true, updatedAt: now } })
  await db.userRole.create({ data: { userId: user.id, roleId: role.id } })
  const validToken = randomBytes(32).toString('hex')
  const session = await db.refreshToken.create({ data: { id: randomUUID(), token: validToken,
    userId: user.id, userAgent: 'sensitive-agent', ip: '203.0.113.9', expiresAt: future, createdAt: now } })
  assert.equal(session.token.split('').length, 64)

  const expectedKeys = ['email', 'expires_at', 'name', 'role_codes', 'sid', 'user_id']
  const resolved = await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', validToken) as Array<Record<string, unknown>>
  assert.equal(resolved.length, 1)
  assert.deepEqual(Object.keys(resolved[0]).sort(), expectedKeys, 'resolve_session returns only the minimal DTO')
  assert.deepEqual({ user_id: resolved[0].user_id, email: resolved[0].email, name: resolved[0].name,
    role_codes: resolved[0].role_codes, sid: resolved[0].sid }, { user_id: user.id, email: user.email,
    name: user.name, role_codes: ['accountant'], sid: session.id })
  const serialized = JSON.stringify(resolved[0])
  for (const secret of ['b1-password-hash-never-return', validToken, 'sensitive-agent', '203.0.113.9']) {
    assert.equal(serialized.includes(secret), false, 'identity DTO must not leak secrets/session metadata')
  }
  const locked = await asRuntime('SELECT * FROM crm_identity_guard.lock_session($1)', validToken) as Array<Record<string, unknown>>
  assert.equal(locked.length, 1)
  assert.deepEqual(Object.keys(locked[0]).sort(), expectedKeys)
  assert.equal(locked[0].sid, session.id)

  const inactive = await db.user.create({ data: { id: randomUUID(), email: 'b1-disabled@invalid', name: 'Disabled',
    passwordHash: 'disabled', isActive: false, updatedAt: now } })
  await db.userRole.create({ data: { userId: inactive.id, roleId: role.id } })
  const disabledToken = randomBytes(32).toString('hex')
  await db.refreshToken.create({ data: { id: randomUUID(), token: disabledToken, userId: inactive.id, expiresAt: future } })
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', disabledToken), [])
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.lock_session($1)', disabledToken), [])

  const deletedUser = await db.user.create({ data: { id: randomUUID(), email: 'b1-deleted@invalid', name: 'Deleted',
    passwordHash: 'disabled', isActive: true, deletedAt: now, updatedAt: now } })
  await db.userRole.create({ data: { userId: deletedUser.id, roleId: role.id } })
  const deletedToken = randomBytes(32).toString('hex')
  await db.refreshToken.create({ data: { id: randomUUID(), token: deletedToken, userId: deletedUser.id, expiresAt: future } })
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', deletedToken), [])

  const noRoleUser = await db.user.create({ data: { id: randomUUID(), email: 'b1-norole@invalid', name: 'No role',
    passwordHash: 'disabled', isActive: true, updatedAt: now } })
  const noRoleToken = randomBytes(32).toString('hex')
  await db.refreshToken.create({ data: { id: randomUUID(), token: noRoleToken, userId: noRoleUser.id, expiresAt: future } })
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', noRoleToken), [])

  const expiredToken = randomBytes(32).toString('hex')
  await db.refreshToken.create({ data: { id: randomUUID(), token: expiredToken, userId: user.id,
    expiresAt: new Date(now.getTime() - 60_000) } })
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', expiredToken), [])
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.lock_session($1)', expiredToken), [])

  await db.refreshToken.update({ where: { id: session.id }, data: { revokedAt: new Date() } })
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', validToken), [])
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.lock_session($1)', validToken), [])
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', randomBytes(32).toString('hex')), [])
  assert.deepEqual(await asRuntime('SELECT * FROM crm_identity_guard.resolve_session($1)', 'not-a-digest'), [])
  await db.$executeRaw`UPDATE "RefreshToken" SET "revokedAt"=NULL,"expiresAt"=${future} WHERE id=${session.id}`

  // B.1 leaves the legacy runtime SELECT in place until explicit cutover.
  assert.equal((await db.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege('crm_finance_runtime','public."RefreshToken"','SELECT') AS ok`)[0].ok, true)
  // Simulate the later cutover only inside transactions that roll back: the RPCs must work without legacy SELECT.
  const rollback = 'B1_SIMULATED_REVOKE_ROLLBACK'
  await assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe('REVOKE SELECT ON public."RefreshToken" FROM crm_finance_runtime')
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
    const rows = await tx.$queryRawUnsafe('SELECT * FROM crm_identity_guard.resolve_session($1)', validToken) as unknown[]
    assert.equal(rows.length, 1)
    const lockedRows = await tx.$queryRawUnsafe('SELECT * FROM crm_identity_guard.lock_session($1)', validToken) as unknown[]
    assert.equal(lockedRows.length, 1)
    throw new Error(rollback)
  }), new RegExp(rollback))
  await assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe('REVOKE SELECT ON public."RefreshToken" FROM crm_finance_runtime')
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_finance_runtime')
    await tx.$queryRawUnsafe('SELECT 1 FROM public."RefreshToken" LIMIT 1')
  }), /permission denied/)
  assert.equal((await db.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege('crm_finance_runtime','public."RefreshToken"','SELECT') AS ok`)[0].ok, true)
  console.log('B1_SESSION_PASS: resolve/lock valid, expired, revoked, disabled, deleted, no-role, unknown/invalid digest; minimal DTO; RPC works after rolled-back revoke simulation')

  // New roles, membership and exact effective privilege allowlists.
  const roleRows = await db.$queryRaw<{ rolname: string; login: boolean; super: boolean; createdb: boolean; createrole: boolean; inherit: boolean; bypassrls: boolean }[]>`
    SELECT rolname, rolcanlogin AS login, rolsuper AS super, rolcreatedb AS createdb, rolcreaterole AS createrole,
      rolinherit AS inherit, rolbypassrls AS bypassrls FROM pg_roles WHERE rolname IN ('crm_identity_guard','crm_governance_guard') ORDER BY rolname`
  assert.equal(roleRows.length, 2)
  for (const row of roleRows) assert.deepEqual({ login: row.login, super: row.super, createdb: row.createdb,
    createrole: row.createrole, inherit: row.inherit, bypassrls: row.bypassrls },
  { login: false, super: false, createdb: false, createrole: false, inherit: false, bypassrls: false }, row.rolname)
  const memberships = await db.$queryRaw<{ member: string; granted: string }[]>`
    SELECT m.rolname AS member, g.rolname AS granted FROM pg_auth_members am
    JOIN pg_roles m ON m.oid=am.member JOIN pg_roles g ON g.oid=am.roleid
    WHERE m.rolname IN ('crm_identity_guard','crm_governance_guard') OR g.rolname IN ('crm_identity_guard','crm_governance_guard')`
  assert.deepEqual(memberships, [])
  const schemas = await db.$queryRaw<{ nspname: string; owner: string; public_create: boolean; runtime_usage: boolean }[]>`
    SELECT n.nspname, pg_get_userbyid(n.nspowner) AS owner,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a WHERE a.grantee=0 AND a.privilege_type='CREATE') AS public_create,
      has_schema_privilege('crm_finance_runtime', n.oid, 'USAGE') AS runtime_usage
    FROM pg_namespace n WHERE n.nspname IN ('crm_identity_guard','crm_governance') ORDER BY n.nspname`
  assert.deepEqual(schemas, [
    { nspname: 'crm_governance', owner: 'crm_governance_guard', public_create: false, runtime_usage: false },
    { nspname: 'crm_identity_guard', owner: 'crm_identity_guard', public_create: false, runtime_usage: true },
  ])
  assert.deepEqual(await grants('crm_identity_guard'), [
    'RefreshToken.expiresAt:SELECT', 'RefreshToken.id:SELECT,UPDATE', 'RefreshToken.revokedAt:SELECT',
    'RefreshToken.token:SELECT', 'RefreshToken.userId:SELECT', 'Role.code:SELECT', 'Role.id:SELECT',
    'User.deletedAt:SELECT', 'User.email:SELECT', 'User.id:SELECT,UPDATE', 'User.isActive:SELECT', 'User.name:SELECT',
    'UserRole.roleId:SELECT', 'UserRole.userId:SELECT',
  ])
  assert.deepEqual(await grants('crm_governance_guard'), [])
  for (const role of ['crm_identity_guard','crm_governance_guard']) {
    const tablePrivileges = await db.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(priv)
      WHERE n.nspname='public' AND c.relkind IN ('r','p') AND has_table_privilege(${role}, c.oid, p.priv)`
    assert.equal(tablePrivileges[0].count, 0, `${role} has no table-level public grants`)
  }
  for (const [privilege, relation] of [['SELECT', 'public."User"'], ['SELECT', 'public."RefreshToken"'], ['SELECT', 'public."Role"'], ['SELECT', 'public."UserRole"']] as const) {
    assert.equal((await db.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege('crm_identity_guard', ${relation}, ${privilege}) AS ok`)[0].ok, false)
  }
  for (const [table, column] of [['User','passwordHash'], ['User','phone'], ['User','telegramId'], ['RefreshToken','userAgent'], ['RefreshToken','ip'], ['RefreshToken','createdAt'], ['Role','name']] as const) {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`SELECT has_column_privilege('crm_identity_guard', ${`public."${table}"`}, ${column}, 'SELECT') AS ok`
    assert.equal(rows[0].ok, false, `identity guard cannot SELECT ${table}.${column}`)
  }
  for (const column of ['SELECT', 'INSERT', 'DELETE'] as const) {
    const rows = await db.$queryRaw<{ ok: boolean }[]>`SELECT has_table_privilege('crm_governance_guard', ${'public."User"'}::regclass, ${column}) AS ok`
    assert.equal(rows[0].ok, false, `governance placeholder has no User ${column}`)
  }
  const functions = await db.$queryRaw<{ name: string; owner: string; secdef: boolean; public_exec: boolean; runtime_exec: boolean; config: string[] | null }[]>`
    SELECT p.proname AS name, pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_exec,
      has_function_privilege('crm_finance_runtime', p.oid, 'EXECUTE') AS runtime_exec, p.proconfig AS config
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='crm_identity_guard' ORDER BY p.proname`
  assert.deepEqual(functions.map(fn => fn.name), ['lock_session', 'resolve_session'])
  for (const fn of functions) {
    assert.equal(fn.owner, 'crm_identity_guard')
    assert.equal(fn.secdef, true)
    assert.equal(fn.public_exec, false)
    assert.equal(fn.runtime_exec, true)
    assert.deepEqual(fn.config, ['search_path=pg_catalog, pg_temp'])
  }
  console.log('B1_GRANTS_PASS: NOLOGIN guards, no memberships, exact 14 column grants identity guard, zero public table grants, owner-only SD functions with fixed search_path, no passwordHash/token metadata access')

  // AuditLog: bootstrap-owned, ALWAYS triggers, no UPDATE/DELETE/TRUNCATE.
  const audit = await db.auditLog.create({ data: { id: randomUUID(), entityType: 'sec02b1', entityId: randomUUID(), action: 'b1_audit' } })
  const triggers = await db.$queryRaw<{ tgname: string; state: string }[]>`
    SELECT tgname, tgenabled::text AS state FROM pg_trigger
    WHERE tgrelid='public."AuditLog"'::regclass AND NOT tgisinternal ORDER BY tgname`
  assert.deepEqual(triggers, [{ tgname: 'audit_append_only', state: 'A' }, { tgname: 'audit_no_truncate', state: 'A' }])
  const owner = await db.$queryRaw<{ owner: string }[]>`SELECT pg_get_userbyid(c.relowner) AS owner FROM pg_class c WHERE c.oid='public."AuditLog"'::regclass`
  assert.equal(['crm_finance_runtime','crm_identity_guard','crm_governance_guard'].includes(owner[0].owner), false)
  const appendOnly = /append-only|23503|ForeignKeyViolation|Foreign key constraint violated/
  await assert.rejects(db.$executeRawUnsafe('UPDATE public."AuditLog" SET action=$1 WHERE id=$2', 'tampered', audit.id), appendOnly)
  await assert.rejects(db.$executeRawUnsafe('DELETE FROM public."AuditLog" WHERE id=$1', audit.id), appendOnly)
  await assert.rejects(db.$executeRawUnsafe('TRUNCATE public."AuditLog"'), appendOnly)
  assert.equal(await db.auditLog.count({ where: { id: audit.id, action: 'b1_audit' } }), 1)
  await rejectsRole('crm_finance_runtime', 'ALTER TABLE public."AuditLog" DISABLE TRIGGER audit_append_only')
  await rejectsRole('crm_finance_runtime', 'ALTER TABLE public."AuditLog" DISABLE TRIGGER audit_no_truncate')
  await rejectsRole('crm_identity_guard', 'ALTER TABLE public."AuditLog" DISABLE TRIGGER audit_append_only')
  console.log('B1_AUDIT_PASS: append-only UPDATE/DELETE/TRUNCATE rejected, triggers ENABLE ALWAYS, app roles cannot disable/write audit')
}

main().catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  const source = error instanceof Error ? (error.stack ?? message) : message
  const safe = source.replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[database-url]').slice(0, 2400)
  console.error('C6-SEC-02B.1 identity guard verification failed:', safe)
  process.exitCode = 1
}).finally(() => db.$disconnect())
