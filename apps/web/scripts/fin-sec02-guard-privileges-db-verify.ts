/** C6-SEC-02A effective privilege hardening on a disposable PostgreSQL database. */
import assert from 'node:assert/strict'
import { PrismaClient } from '@prisma/client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })

const runtime = 'crm_finance_runtime'
const guards = ['crm_payment_receipt_guard', 'crm_payment_received_guard', 'crm_wip_guard'] as const
const trusted = [...guards, 'crm_finance_auth_broker', 'crm_trusted_session_issuer'] as const
const expectedRole = {
  crm_finance_runtime: { login: false, superuser: false, createdb: false, createrole: false, inherit: true, bypassrls: false },
  crm_payment_receipt_guard: { login: false, superuser: false, createdb: false, createrole: false, inherit: false, bypassrls: false },
  crm_payment_received_guard: { login: false, superuser: false, createdb: false, createrole: false, inherit: false, bypassrls: false },
  crm_wip_guard: { login: false, superuser: false, createdb: false, createrole: false, inherit: false, bypassrls: false },
  crm_finance_auth_broker: { login: false, superuser: false, createdb: false, createrole: false, inherit: false, bypassrls: false },
  crm_trusted_session_issuer: { login: false, superuser: false, createdb: false, createrole: false, inherit: false, bypassrls: false },
}
const expectedTablePrivileges: Record<string, string[]> = {
  crm_payment_received_guard: [
    'ProjectPayment:SELECT',
    'ProjectPaymentReceivedJournal:DELETE,INSERT,SELECT,UPDATE',
  ],
  crm_wip_guard: [
    'CostEvent:SELECT',
    'InventoryValuation:SELECT',
    'InventoryValuationLedger:SELECT',
    'Production:SELECT',
    'WarehouseTransaction:SELECT',
    'WorkshopWipLot:DELETE,INSERT,SELECT,UPDATE',
    'WorkshopWipMovement:SELECT',
    'WorkshopWipOperation:SELECT',
  ],
  crm_payment_receipt_guard: [
    'AcceptanceAct:SELECT',
    'AcceptanceAllocation:SELECT',
    'ApprovalRequest:SELECT',
    'AuditLog:INSERT',
    'BankStatement:SELECT',
    'BankTransaction:SELECT',
    'Category:SELECT',
    'ClaimCase:SELECT',
    'ClaimSettlement:SELECT',
    'ClaimSettlementLine:SELECT',
    'Contact:SELECT',
    'ContractObligation:SELECT',
    'DesignerBonus:SELECT',
    'DesignerBonusQualification:INSERT,SELECT',
    'FinanceCashDocument:INSERT,SELECT',
    'FinanceCredit:INSERT,SELECT',
    'FinanceCreditMovement:INSERT,SELECT',
    'FinanceOutbox:INSERT,SELECT',
    'FinancialCommand:INSERT,SELECT',
    'PeriodClose:SELECT',
    'Project:SELECT',
    'ProjectPayment:DELETE,SELECT',
    'ProjectPaymentRefund:INSERT,SELECT',
    'RevenueRecognition:SELECT',
    'Transaction:INSERT,SELECT',
    'TransactionMatchingAudit:INSERT,SELECT',
    'UnresolvedTransaction:SELECT',
  ],
}
const expectedAuthColumns: Record<string, string[]> = {
  crm_payment_receipt_guard: [
    'RefreshToken.expiresAt:SELECT',
    'RefreshToken.id:UPDATE',
    'RefreshToken.revokedAt:SELECT',
    'RefreshToken.token:SELECT',
    'RefreshToken.userId:SELECT',
    'Role.code:SELECT',
    'Role.id:SELECT',
    'User.deletedAt:SELECT',
    'User.id:SELECT,UPDATE',
    'User.isActive:SELECT',
    'UserRole.roleId:SELECT',
    'UserRole.userId:SELECT',
  ],
  crm_finance_auth_broker: [
    'RefreshToken.expiresAt:SELECT',
    'RefreshToken.id:SELECT',
    'RefreshToken.revokedAt:SELECT',
    'RefreshToken.token:SELECT',
    'RefreshToken.userId:SELECT',
    'Role.code:SELECT',
    'Role.id:SELECT',
    'User.deletedAt:SELECT',
    'User.email:SELECT',
    'User.id:SELECT',
    'User.isActive:SELECT',
    'User.name:SELECT',
    'UserRole.roleId:SELECT',
    'UserRole.userId:SELECT',
  ],
  crm_trusted_session_issuer: [
    'RefreshToken.createdAt:INSERT',
    'RefreshToken.expiresAt:INSERT',
    'RefreshToken.id:INSERT,SELECT',
    'RefreshToken.token:INSERT',
    'RefreshToken.userId:INSERT',
    'Role.code:SELECT',
    'Role.id:SELECT',
    'User.deletedAt:SELECT',
    'User.email:SELECT',
    'User.id:SELECT',
    'User.isActive:SELECT',
    'User.lastLoginAt:SELECT,UPDATE',
    'User.name:SELECT',
    'User.passwordHash:SELECT',
    'User.updatedAt:SELECT,UPDATE',
    'UserRole.roleId:SELECT',
    'UserRole.userId:SELECT',
  ],
}
// FIN-D.3A adds the signed-grant claim-execution RPC; FIN-D.3A-REMEDIATION-02 adds two
// narrow SECURITY DEFINER authority readers (limited guard owner, runtime-only EXECUTE).
// They are independent of the receipt cutover.
const claimExecutionRpcNames = ['authorize_claim_settlement_execution',
  'claim_settlement_authority_for', 'claim_settlement_authority_for_command']
const runtimeRpcNames = [...claimExecutionRpcNames, 'delete_empty_stage', 'post_bank_receipt', 'post_client_refund', 'post_manual_receipt']

function sorted(values: string[]) { return [...values].sort() }

async function tablePrivileges(role: string) {
  const rows = await db.$queryRaw<{ relname: string; privs: string }[]>`
    SELECT c.relname, string_agg(p.priv, ',' ORDER BY p.priv) AS privs
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles rol ON rol.rolname = ${role}
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(priv)
    WHERE n.nspname = 'public' AND c.relkind IN ('r','p')
      AND has_table_privilege(rol.rolname, c.oid, p.priv)
    GROUP BY c.relname
    ORDER BY c.relname`
  return rows.map(row => `${row.relname}:${row.privs}`)
}

async function authColumnPrivileges(role: string) {
  const rows = await db.$queryRaw<{ field: string; privs: string }[]>`
    SELECT c.relname || '.' || a.attname AS field,
      string_agg(DISTINCT p.priv, ',' ORDER BY p.priv) AS privs
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
    JOIN pg_roles rol ON rol.rolname = ${role}
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(priv)
    WHERE n.nspname = 'public' AND c.relname IN ('User','UserRole','Role','RefreshToken')
      AND has_column_privilege(rol.rolname, c.oid, a.attnum, p.priv)
    GROUP BY a.attnum, field
    ORDER BY field`
  return rows.map(row => `${row.field}:${row.privs}`)
}

async function asRole(role: string, sql: string) {
  assert(runtime === role || trusted.includes(role as typeof trusted[number]))
  return db.$transaction(async tx => {
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`)
    return tx.$queryRawUnsafe(sql)
  })
}

async function deniedSetRole(role: string) {
  await assert.rejects(db.$transaction(async tx => {
    // Use a real runtime session identity, not a superuser session that merely
    // changed current_user (the latter would keep the superuser SET ROLE right).
    await tx.$executeRawUnsafe('SET LOCAL SESSION AUTHORIZATION crm_finance_runtime')
    await tx.$executeRawUnsafe(`SET LOCAL ROLE "${role}"`)
    await tx.$queryRawUnsafe('SELECT 1')
  }), /permission denied to set role/)
}

async function guardFunctions(securityDefinerOnly: boolean) {
  return db.$queryRaw<{ owner: string; name: string; public_execute: boolean; runtime_execute: boolean; config: string[] | null }[]>`
    SELECT r.rolname AS owner, p.proname AS name,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute,
      has_function_privilege('crm_finance_runtime', p.oid, 'EXECUTE') AS runtime_execute,
      p.proconfig AS config
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
    WHERE n.nspname IN ('crm_finance_guard','public') AND r.rolname = 'crm_payment_receipt_guard'
      AND (${securityDefinerOnly} = false OR p.prosecdef = true)
    UNION ALL
    SELECT r.rolname AS owner, p.proname AS name,
      EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute,
      has_function_privilege('crm_finance_runtime', p.oid, 'EXECUTE') AS runtime_execute,
      p.proconfig AS config
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles r ON r.oid = p.proowner
    WHERE n.nspname = 'public' AND r.rolname IN ('crm_payment_received_guard','crm_wip_guard')
      AND (${securityDefinerOnly} = false OR p.prosecdef = true)
    ORDER BY owner, name`
}

async function main() {
  const roles = await db.$queryRaw<{ rolname: string; login: boolean; superuser: boolean; createdb: boolean; createrole: boolean; inherit: boolean; bypassrls: boolean }[]>`
    SELECT rolname, rolcanlogin AS login, rolsuper AS superuser, rolcreatedb AS createdb,
      rolcreaterole AS createrole, rolinherit AS "inherit", rolbypassrls AS bypassrls
    FROM pg_roles WHERE rolname IN ('crm_finance_runtime','crm_payment_receipt_guard','crm_payment_received_guard',
      'crm_wip_guard','crm_finance_auth_broker','crm_trusted_session_issuer')`
  assert.equal(roles.length, Object.keys(expectedRole).length)
  for (const role of roles) {
    const expected = expectedRole[role.rolname as keyof typeof expectedRole]
    assert.deepEqual({ login: role.login, superuser: role.superuser, createdb: role.createdb,
      createrole: role.createrole, inherit: role.inherit, bypassrls: role.bypassrls }, expected, role.rolname)
  }
  const memberships = await db.$queryRaw<{ member: string; granted: string; admin: boolean }[]>`
    SELECT member.rolname AS member, granted.rolname AS granted, am.admin_option AS admin
    FROM pg_auth_members am JOIN pg_roles member ON member.oid = am.member JOIN pg_roles granted ON granted.oid = am.roleid
    WHERE member.rolname LIKE 'crm_%' OR granted.rolname LIKE 'crm_%'`
  assert.deepEqual(memberships, [], 'trusted roles and runtime have no role memberships')
  for (const role of [...trusted, runtime]) {
    const forbidden = await db.$queryRaw<{ can_create_public: boolean; can_create_guard: boolean }[]>`
      SELECT has_schema_privilege(${role}, 'public', 'CREATE') AS can_create_public,
        has_schema_privilege(${role}, 'crm_finance_guard', 'CREATE') AS can_create_guard`
    assert.equal(forbidden[0].can_create_public, false, `${role} cannot create in public`)
    if (role !== 'crm_payment_receipt_guard') {
      assert.equal(forbidden[0].can_create_guard, false, `${role} cannot create in the guard schema`)
    }
  }
  const publicCreate = await db.$queryRaw<{ allowed: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM pg_namespace n, aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a
      WHERE n.nspname IN ('public','crm_finance_guard') AND a.grantee = 0 AND a.privilege_type = 'CREATE'
    ) AS allowed`
  assert.equal(publicCreate[0].allowed, false, 'PUBLIC cannot create objects in public/guard schemas')

  for (const [role, expected] of Object.entries(expectedTablePrivileges)) {
    assert.deepEqual(await tablePrivileges(role), sorted(expected), `${role} public table allowlist`)
  }
  for (const [role, expected] of Object.entries(expectedAuthColumns)) {
    assert.deepEqual(await authColumnPrivileges(role), sorted(expected), `${role} auth column allowlist`)
  }

  const defaults = await db.$queryRaw<{ role: string; objtype: string; public_execute: boolean }[]>`
    SELECT pg_get_userbyid(d.defaclrole) AS role, d.defaclobjtype::text AS objtype,
      EXISTS (SELECT 1 FROM aclexplode(d.defaclacl) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_execute
    FROM pg_default_acl d WHERE pg_get_userbyid(d.defaclrole) IN ('crm_payment_receipt_guard','crm_payment_received_guard','crm_wip_guard')`
  assert.deepEqual(defaults.map(row => [row.role, row.objtype, row.public_execute]).sort(),
    guards.map(role => [role, 'f', false]).sort(), 'guard default function EXECUTE is owner-only')

  const sdBefore = await guardFunctions(true)
  assert(sdBefore.length >= 8)
  for (const fn of sdBefore) {
    assert.equal(fn.public_execute, false, `${fn.owner}.${fn.name} PUBLIC EXECUTE`)
    const path = fn.config?.find(value => value.startsWith('search_path='))
    assert(path === 'search_path=pg_catalog, public, pg_temp' || path === 'search_path=pg_catalog, pg_temp',
      `${fn.owner}.${fn.name} fixed safe search_path`)
  }
  const active = await db.$queryRaw<{ active: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM crm_finance_guard.receipt_cutover) AS active`
  if (!active[0].active) {
    assert.deepEqual(sdBefore.filter(fn => fn.runtime_execute).map(fn => fn.name).sort(), sorted(claimExecutionRpcNames),
      'pre-cutover runtime only has the independent FIN-D.3A claim-execution RPC')
    await db.$executeRawUnsafe('SELECT crm_finance_guard.activate_receipt_cutover()')
  }

  const allAfter = await guardFunctions(false)
  for (const fn of allAfter) assert.equal(fn.public_execute, false, `${fn.owner}.${fn.name} PUBLIC EXECUTE after cutover`)
  assert.deepEqual(allAfter.filter(fn => fn.runtime_execute).map(fn => fn.name).sort(), sorted(runtimeRpcNames),
    'runtime EXECUTE is limited to the four cutover RPCs')

  // Direct SQL as runtime: own read surface remains, credentials and trusted tables do not.
  await asRole(runtime, 'SELECT id, email, name, "isActive", "deletedAt" FROM "User" LIMIT 0')
  await assert.rejects(asRole(runtime, 'SELECT "passwordHash" FROM "User" LIMIT 0'), /permission denied for (table|column)/)
  await assert.rejects(asRole(runtime, 'SELECT 1 FROM crm_finance_guard.auth_keyver LIMIT 0'), /permission denied for table/)
  await assert.rejects(asRole(runtime, 'SELECT 1 FROM crm_finance_guard.operation_grant LIMIT 0'), /permission denied for table/)
  await assert.rejects(asRole(runtime, 'UPDATE "ProjectPayment" SET "receivedAmount" = "receivedAmount" WHERE false'), /permission denied/)

  // Receipt guard has only the auth columns needed by authorize_grant(); it cannot read credentials or mutate a session id.
  await asRole('crm_payment_receipt_guard', 'SELECT id, "isActive", "deletedAt" FROM "User" LIMIT 0')
  await asRole('crm_payment_receipt_guard', 'SELECT "userId", token, "revokedAt", "expiresAt" FROM "RefreshToken" LIMIT 0')
  await asRole('crm_payment_receipt_guard', 'SELECT id, code FROM "Role" LIMIT 0')
  await db.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_payment_receipt_guard')
    await tx.$queryRawUnsafe('SELECT "userId", token, "revokedAt", "expiresAt" FROM "RefreshToken" LIMIT 1 FOR SHARE')
  })
  await assert.rejects(asRole('crm_payment_receipt_guard', 'SELECT "passwordHash" FROM "User" LIMIT 0'), /permission denied for (table|column)/)
  await assert.rejects(asRole('crm_payment_receipt_guard', 'SELECT "userAgent", ip FROM "RefreshToken" LIMIT 0'), /permission denied/)
  await assert.rejects(db.$transaction(async tx => {
    await tx.$executeRawUnsafe('SET LOCAL ROLE crm_payment_receipt_guard')
    await tx.$executeRawUnsafe('UPDATE "RefreshToken" SET token = token WHERE false')
  }), /permission denied/)
  await assert.rejects(asRole('crm_payment_received_guard', 'SELECT 1 FROM "User" LIMIT 0'), /permission denied for table/)
  await assert.rejects(asRole('crm_wip_guard', 'SELECT 1 FROM "User" LIMIT 0'), /permission denied for table/)

  // The untrusted login-role shapes used in tests cannot SET ROLE into any trusted owner.
  for (const role of trusted) await deniedSetRole(role)

  console.log('C6-SEC-02A PASS: exact guard/broker/issuer table+column allowlists; no app memberships; no PUBLIC/guard EXECUTE; fixed search_path; runtime cannot SET ROLE; runtime cannot read passwordHash/private guard tables; receipt guard has only required auth columns plus the PostgreSQL row-lock column; cutover RPCs PASS')
}

main().catch(error => {
  const message = error instanceof Error ? error.message : String(error)
  const source = error instanceof Error ? (error.stack ?? message) : message
  const safe = source.replace(/postgres(?:ql)?:\/\/[^\s]+/g, '[database-url]').slice(0, 2600)
  console.error('C6-SEC-02A privilege verification failed:', safe)
  process.exitCode = 1
}).finally(() => db.$disconnect())
