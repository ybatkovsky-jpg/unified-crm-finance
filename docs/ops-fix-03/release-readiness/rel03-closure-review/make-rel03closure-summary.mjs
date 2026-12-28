import fs from 'node:fs'
const dir = 'D:/CLAUDE/Project/unified-crm-finance/.session'
const parse = (file) => {
  const b = fs.readFileSync(dir + '/' + file)
  const u8 = b.toString('utf8')
  const u16 = b.toString('utf16le')
  const u8clean = u8.replace(/\u0000/g, '')
  const grab = (s) => (s.match(/(?:RESULT|FINAL_BASIC_START|FINAL_BASIC_END|FIN_REGRESSION_START|FIN_REGRESSION_END|MIGRATE_FAIL)[^\r\n\x00]{0,110}/g) || []).map((x) => x.replace(/\s+/g, ' ').trim())
  return [...new Set([...grab(u8), ...grab(u8clean), ...grab(u16)])]
}
const lines = []
lines.push('REL-03-CLOSURE FINAL REGRESSION SUMMARY')
lines.push('Product SHA: 518ebc18edd8c4e1171178883828c03c456eb21d (release/crm-commercial-rc)')
lines.push('Date: 2026-12-28 (Asia/Vladivostok), 21:45-~21:56')
lines.push('Working tree at commit 518ebc18 (tracked clean; next-env restored after build).')
lines.push('')
lines.push('CI on exact SHA: crm-container.yml run 52288080146 — completed SUCCESS (smoke + postgres-org-db).')
lines.push('')
lines.push('BASIC (run-rel03closure-basic.ps1):')
for (const l of parse('rel03closure-basic-basic-summary.txt')) lines.push('  ' + l)
lines.push('')
lines.push('FIN (run-rel03closure-fin.ps1):')
for (const l of parse('rel03closure-fin-regression-summary.txt')) lines.push('  ' + l)
lines.push('')
const http = (mode) => {
  try {
    const j = JSON.parse(fs.readFileSync(dir + `/rel03closure-http-${mode}.json`, 'utf8'))
    return `HTTP ${mode.toUpperCase()}: tests=${j.tests} passed=${j.passed} failed=${j.failed}`
  } catch { return `HTTP ${mode.toUpperCase()}: missing` }
}
lines.push('HTTP OFF/ON after R3-FINAL hardening (production build, fresh DB, explicit SESSION_COOKIE_SECURE=true override, APP_URL=http://127.0.0.1:3100):')
lines.push('  ' + http('off'))
lines.push('  ' + http('on'))
lines.push('')
lines.push('VITEST (from basic regression log): 158 files passed | 7 skipped; 1832 tests passed | 10 skipped')
lines.push('ORG/LMS DB: 9 files / 14 passed / 0 failed / 0 skipped'); lines.push('REAL DB CLOSURE VERIFY: REL03_CLOSURE_DB_ALL_PASS (fresh 146 DB; invoice/payment/project revocation/deactivation, no changes, authorized completion)')
lines.push('RESTRICTED HTTP (updated harness with APP_URL + Origin): FIN_D3A_HTTP_ALL_PASS (exit 0)')
lines.push('')
lines.push('Hardening test files: trusted-origin.test.ts (Referer/Origin/HEAD), read-routes-hardening.test.ts (six GET routes: cross-site/HEAD no writes, same-origin lazy maintenance), sec102-fresh-hardening.test.ts (deactivation, revoked role, no partial write, authorized completion for project-payments update/delete, invoices.create, warehouse.create).')
fs.writeFileSync(dir + '/rel03closure-regression-summary.txt', lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))
