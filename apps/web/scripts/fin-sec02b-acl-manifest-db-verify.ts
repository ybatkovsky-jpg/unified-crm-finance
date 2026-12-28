/** Full effective privilege manifest for C6-SEC-02A/B.1 (A-R01..A-R04). */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { PrismaClient } from '@prisma/client'

const database = new URL(process.env.DATABASE_URL ?? '')
assert(['127.0.0.1', 'localhost'].includes(database.hostname) &&
  /^\/fin_dl_test_[a-z0-9_]+$/.test(database.pathname), 'isolated local test database required')
const db = new PrismaClient({ datasourceUrl: database.toString() })
const fixture = new URL('./fin-sec02b-acl-manifest.expected.json', import.meta.url)

async function collect() {
  const roles = await db.$queryRaw<unknown[]>`
    SELECT rolname, rolsuper AS super, rolcanlogin AS login, rolcreatedb AS createdb, rolcreaterole AS createrole,
      rolinherit AS inherit, rolbypassrls AS bypassrls FROM pg_roles WHERE rolname NOT LIKE 'pg_%' ORDER BY rolname`
  const memberships = await db.$queryRaw<unknown[]>`
    SELECT member.rolname AS member, granted.rolname AS granted_role, am.admin_option AS admin_option,
      am.inherit_option AS inherit_option, am.set_option AS set_option
    FROM pg_auth_members am JOIN pg_roles member ON member.oid=am.member JOIN pg_roles granted ON granted.oid=am.roleid
    WHERE member.rolname LIKE 'crm_%' OR granted.rolname LIKE 'crm_%' ORDER BY 1,2`
  const schemas = await db.$queryRaw<unknown[]>`
    SELECT n.nspname AS name, pg_get_userbyid(n.nspowner) AS owner,
      coalesce(string_agg((CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END) || ':' || a.privilege_type,
        ',' ORDER BY a.grantee, a.privilege_type), '') AS acl
    FROM pg_namespace n LEFT JOIN LATERAL aclexplode(coalesce(n.nspacl, acldefault('n', n.nspowner))) a ON true
    WHERE n.nspname IN ('public','crm_finance_guard','crm_identity_guard','crm_governance')
    GROUP BY n.nspname, n.nspowner ORDER BY n.nspname`
  const tables = await db.$queryRaw<unknown[]>`
    SELECT r.rolname AS role, n.nspname AS schema, c.relname AS object,
      pg_get_userbyid(c.relowner) AS owner, c.relkind::text AS kind,
      string_agg(p.priv, ',' ORDER BY p.priv) AS privileges
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.rolname LIKE 'crm_%'
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE'),('TRUNCATE'),('REFERENCES'),('TRIGGER')) p(priv)
    WHERE n.nspname IN ('public','crm_finance_guard','crm_identity_guard','crm_governance')
      AND c.relkind IN ('r','p','v','m','f')
      AND has_table_privilege(r.rolname, c.oid, p.priv)
    GROUP BY r.rolname,n.nspname,c.relname,c.relowner,c.relkind ORDER BY 1,2,3`
  const columns = await db.$queryRaw<unknown[]>`
    SELECT r.rolname AS role, n.nspname AS schema, c.relname AS object, a.attname AS column,
      string_agg(DISTINCT p.priv, ',' ORDER BY p.priv) AS privileges
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
    JOIN pg_roles r ON r.rolname LIKE 'crm_%'
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('REFERENCES')) p(priv)
    WHERE n.nspname IN ('public','crm_finance_guard','crm_identity_guard','crm_governance')
      AND c.relkind IN ('r','p','v','m','f')
      AND has_column_privilege(r.rolname, c.oid, a.attnum, p.priv)
      AND NOT has_table_privilege(r.rolname, c.oid, p.priv)
    GROUP BY r.rolname,n.nspname,c.relname,a.attnum,a.attname ORDER BY 1,2,3,a.attnum`
  const sequences = await db.$queryRaw<unknown[]>`
    SELECT r.rolname AS role, n.nspname AS schema, c.relname AS object, pg_get_userbyid(c.relowner) AS owner,
      string_agg(p.priv, ',' ORDER BY p.priv) AS privileges
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_roles r ON r.rolname LIKE 'crm_%'
    CROSS JOIN (VALUES ('USAGE'),('SELECT'),('UPDATE')) p(priv)
    WHERE n.nspname IN ('public','crm_finance_guard','crm_identity_guard','crm_governance')
      AND c.relkind='S' AND has_sequence_privilege(r.rolname, c.oid, p.priv)
    GROUP BY r.rolname,n.nspname,c.relname,c.relowner ORDER BY 1,2,3`
  const functions = await db.$queryRaw<unknown[]>`
    SELECT pg_get_userbyid(p.proowner) AS owner, n.nspname AS schema, p.proname AS name,
      pg_get_function_identity_arguments(p.oid) AS args, p.prosecdef AS secdef,
      coalesce(array_to_string(p.proconfig, ','), '') AS config,
      coalesce(string_agg(CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END || ':' || a.privilege_type,
        ',' ORDER BY a.grantee, a.privilege_type), '') AS execute_acl,
      has_function_privilege('public', p.oid, 'EXECUTE') AS public_execute,
      (SELECT coalesce(string_agg(r.rolname, ',' ORDER BY r.rolname), '')
         FROM pg_roles r WHERE r.rolname LIKE 'crm_%' AND has_function_privilege(r.oid, p.oid, 'EXECUTE')) AS effective_crm_execute
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner
    LEFT JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      ON a.privilege_type='EXECUTE'
    WHERE n.nspname IN ('public','crm_finance_guard','crm_identity_guard','crm_governance')
    GROUP BY p.oid, n.nspname, p.proname, p.proargtypes, p.prosecdef, p.proconfig, o.rolname
    ORDER BY owner, schema, name, args`
  const defaults = await db.$queryRaw<unknown[]>`
    SELECT pg_get_userbyid(d.defaclrole) AS owner, coalesce(n.nspname, '<global>') AS schema,
      d.defaclobjtype::text AS objtype,
      coalesce(string_agg((CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END) || ':' || a.privilege_type,
        ',' ORDER BY a.grantee, a.privilege_type), '') AS acl
    FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid=d.defaclnamespace
    LEFT JOIN LATERAL aclexplode(d.defaclacl) a ON true
    GROUP BY d.oid, n.nspname ORDER BY 1,2,3`
  const securityDefiner = await db.$queryRaw<unknown[]>`
    SELECT pg_get_userbyid(p.proowner) AS owner, n.nspname AS schema, p.proname AS name,
      pg_get_function_identity_arguments(p.oid) AS args, coalesce(array_to_string(p.proconfig, ','), '') AS config
    FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace JOIN pg_roles o ON o.oid=p.proowner
    WHERE p.prosecdef AND n.nspname NOT LIKE 'pg_%' AND n.nspname <> 'information_schema'
    ORDER BY owner, schema, name, args`
  return { version: 1, roles, memberships, schemas, tables, columns, sequences, functions, defaults, securityDefiner }
}

async function main() {
  const manifest = await collect()
  const serialized = JSON.stringify(manifest, null, 2) + '\n'
  if (process.env.WRITE_ACL_MANIFEST === '1') {
    // Only for a clean canonical cluster: refresh the reviewed fixture after an intentional
    // privilege change, then rerun this verifier without the flag for an exact comparison.
    writeFileSync(fixture, serialized, 'utf8')
    console.log(`ACL_MANIFEST_WRITTEN: ${manifest.roles.length} roles, ${manifest.tables.length} table grants, ${manifest.columns.length} column grants, ${manifest.functions.length} function ACLs`)
    return
  }
  const expected = readFileSync(fixture, 'utf8').replace(/\r\n/g, '\n')
  assert.equal(serialized, expected, 'effective privilege manifest must match the reviewed allowlist exactly')
  console.log(`B1_ACL_COMPLETE_PASS: exact reviewed manifest (${manifest.roles.length} roles, ${manifest.tables.length} table grants, ${manifest.columns.length} column grants, ${manifest.sequences.length} sequence grants, ${manifest.functions.length} effective function ACLs, ${manifest.defaults.length} default ACL rows, ${manifest.securityDefiner.length} SECURITY DEFINER functions)`)
}
main().catch(error => {
  console.error('C6-SEC-02B.1 ACL manifest verification failed:', error instanceof Error ? error.name : 'unknown')
  process.exitCode = 1
}).finally(() => db.$disconnect())
