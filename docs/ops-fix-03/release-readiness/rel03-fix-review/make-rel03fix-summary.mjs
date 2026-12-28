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
lines.push('REL-03-FIX FINAL REGRESSION SUMMARY')
lines.push('Product SHA: e189b7e6d7d476920e1a1666e79924000e1ca18d (release/crm-commercial-rc)')
lines.push('Date: 2026-12-28 (Asia/Vladivostok), 20:46-21:01')
lines.push('')
lines.push('Note: the first full regression run (on f9c669d6, before the test-harness-only commits) had one FAIL:')
lines.push('  fin-d3a-execution-http-verify.ts exit=1 (404 !== 401): the harness spawned Next with its own env and did not pass CRM_PILOT_CLAIMS_ENABLED -> claims correctly closed; fixed in 70f1e25a.')
lines.push('  CI smoke on f9c669d6 failed at the same class: smoke-pilot expects GET /api/claims 401 without credentials, while claims is OFF by default; fixed in e189b7e6 (smoke server + restored server started with CRM_PILOT_CLAIMS_ENABLED=1 and CRM_PILOT_LEARNING_ENABLED=1; full-scope regression ON mode).')
lines.push('  Failed logs preserved: rel03fix-basic-http.log, ci-fail-f9c669d6.log.')
lines.push('  Re-run on the same final code: rel03fix-basic-http-fixed.log -> FIN_D3A_HTTP_ALL_PASS (exit 0).')
lines.push('')
lines.push('BASIC (rel03fix-basic-basic-summary.txt, adapted run-final-basic.ps1):')
for (const l of parse('rel03fix-basic-basic-summary.txt')) lines.push('  ' + l)
lines.push('')
lines.push('FIN (rel03fix-fin-regression-summary.txt, adapted run-fin-regression.ps1):')
for (const l of parse('rel03fix-fin-regression-summary.txt')) lines.push('  ' + l)
lines.push('')
const http = (mode) => {
  try {
    const j = JSON.parse(fs.readFileSync(dir + `/rel03fix-http-${mode}.json`, 'utf8'))
    return `HTTP ${mode.toUpperCase()}: tests=${j.tests} passed=${j.passed} failed=${j.failed}`
  } catch { return `HTTP ${mode.toUpperCase()}: missing` }
}
lines.push('HTTP OFF/ON (production build, explicit Secure cookie, SESSION_COOKIE_SECURE=true override):')
lines.push('  ' + http('off'))
lines.push('  ' + http('on'))
lines.push('')
lines.push('FINAL (after test-harness/workflow-only commits 70f1e25a and e189b7e6, app code unchanged):')
lines.push('  tsc --noEmit: exit 0 (21:00)')
lines.push('  full Vitest: exit 0 - 155 files passed | 7 skipped; 1809 tests passed | 10 skipped')
lines.push('  fixed restricted-runtime HTTP: FIN_D3A_HTTP_ALL_PASS (rel03fix-basic-http-fixed.log)')
fs.writeFileSync(dir + '/rel03fix-regression-summary.txt', lines.join('\n') + '\n', 'utf8')
console.log(lines.join('\n'))
