/**
 * C6-PERF-02 DL-A final — static lock-order inventory (source scan only, no product changes).
 *
 * Lists every function/method in src/lib/db that takes a financial lock or advisory lock,
 * whether it is an exported public entry (top-level exported function or method of an exported
 * class) or a local helper, and flags mutations/row locks/advisory locks that appear BEFORE the
 * first U0 lock in that function. The flagged list is a review list of candidates, not proof of
 * a defect by itself (a helper may rely on its caller's U0; a function may contain more than one
 * transaction). Run from apps/web:  node scripts/fin-c6-lock-order-inventory.mjs
 */
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = join(process.cwd(), 'src', 'lib', 'db')
const files = readdirSync(dir).filter(f => f.endsWith('.ts')).sort()
const U0 = /lockFreshActorForUpdate\s*\(|lockFinancePosting\s*\(|lockUserAdministration\s*\(|lockFinancialWriter\s*\(|lockFinancialClosure\s*\(|deps\.lockFinancialWriter\s*\(/
const F3 = /lockFinancialWriter\s*\(|lockFinancialClosure\s*\(|deps\.lockFinancialWriter\s*\(/
const FRESH = /lockFreshActorForUpdate\s*\(|lockFinancePosting\s*\(|lockUserAdministration\s*\(|fresh[A-Z]\w*Actor\s*\(|scopeFresh\s*\(|authorizeSession\?\.\(|\.authorize(?:Locked)?\?\.\(|authorizeLocked\?\.\(/
const ROW_LOCK_CALL = /\b(?:await\s+)?(?:lockProject|lockAct|lockOpenOrder|lockProjectRow|lockProductionRow|lockProjectPayment|lockBomRows|lockBom|lockInvoice|lockLogisticsProject|lockInstallationProject|lockStageProject|lockProjectBomForUpdate|lockWipProject|lockWipProduction|lockedProduction)\s*\(/
const LOCK_CALL = /lockFreshActorForUpdate\s*\(|lockFinancePosting\s*\(|lockFinancialWriter\s*\(|lockFinancialClosure\s*\(|deps\.lockFinancialWriter\s*\(|lockUserAdministration\s*\(|lock[A-Z][A-Za-z0-9_]*\s*\(|pg_advisory_xact_lock(?:_shared)?\s*\(/
const MUTATION = /\.(create|createMany|update|updateMany|upsert|delete|deleteMany|executeRaw|executeRawUnsafe)\s*\(|FOR\s+(UPDATE|SHARE|KEY\s+SHARE)\b|INSERT\s+INTO|UPDATE\s+"|DELETE\s+FROM/i
const TOP_FN = /^(export\s+)?(async\s+)?function\s+([A-Za-z0-9_$]+)\s*\(/
const TOP_CONST = /^(export\s+)?const\s+([A-Za-z0-9_$]+)\s*=\s*(async\s*)?\(/
const CLASS_START = /^(export\s+)?class\s+([A-Za-z0-9_$]+)/
const COMMENT_LINE = /^\s*(\/\/|\*|\/\*)/
const DECLARATION_LINE = /^(export\s+)?(async\s+)?function\s+|^ {1,2}(?:public |private |protected )?(?:static )?(async\s+)?[A-Za-z0-9_$]+\s*\(/

const functions = []
for (const file of files) {
  const lines = readFileSync(join(dir, file), 'utf8').split(/\r?\n/)
  let currentClass = null
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const cls = line.match(CLASS_START)
    if (cls) { currentClass = { name: cls[2], exported: !!cls[1] }; continue }
    if (line.startsWith('}') && line.trim() === '}') { currentClass = null; continue }
    if (currentClass && currentClass.indent === undefined) {
      if (line.trim()) currentClass.indent = line.length - line.trimStart().length
    }
    let fn = null
    let m = line.match(TOP_FN)
    if (m) fn = { name: m[3], exported: !!m[1], method: false, start: i }
    if (!fn) { m = line.match(TOP_CONST); if (m) fn = { name: m[2], exported: !!m[1], method: false, start: i } }
    if (!fn && currentClass && currentClass.indent !== undefined) {
      const methodStart = new RegExp(`^ {${currentClass.indent}}(?:public |private |protected )?(?:static )?(async\\s+)?([A-Za-z0-9_$]+)\\s*\\(`)
      m = line.match(methodStart)
      if (m && !['if', 'for', 'while', 'switch', 'catch', 'return', 'else'].includes(m[2])) {
        fn = { name: m[2], exported: currentClass.exported, method: true, className: currentClass.name, start: i }
      }
    }
    if (fn) { functions.push({ file, ...fn }); }
  }
}
// assign end lines: next function in the same file (or EOF)
const byFile = new Map()
for (const f of functions) { if (!byFile.has(f.file)) byFile.set(f.file, []); byFile.get(f.file).push(f) }
for (const [file, list] of byFile) {
  list.sort((a, b) => a.start - b.start)
  for (let i = 0; i < list.length; i++) list[i].end = i + 1 < list.length ? list[i + 1].start - 1 : 1e9
}

const out = []
const flagged = []
for (const [file, list] of [...byFile.entries()].sort(([a], [b]) => a.localeCompare(b))) {
  const lines = readFileSync(join(dir, file), 'utf8').split(/\r?\n/)
  for (const fn of list) {
    const body = lines.slice(fn.start, Math.min(fn.end, lines.length))
    const offsets = []
    body.forEach((l, idx) => {
      if (COMMENT_LINE.test(l) || DECLARATION_LINE.test(l)) return
      if (LOCK_CALL.test(l)) offsets.push(idx)
    })
    if (!offsets.length) continue
    const abs = (idx) => fn.start + idx + 1
    const firstU0Idx = body.findIndex(l => U0.test(l))
    const lockLines = offsets.map(idx => ({ line: abs(idx), text: body[idx].trim().slice(0, 170) }))
    const early = []
    const limit = firstU0Idx >= 0 ? firstU0Idx : body.length
    for (let idx = 0; idx < limit; idx++) {
      const l = body[idx]
      if (COMMENT_LINE.test(l) || DECLARATION_LINE.test(l) || /createHash/.test(l)) continue
      if (MUTATION.test(l)) early.push({ line: abs(idx), kind: 'mutation', text: l.trim().slice(0, 170) })
      else if (LOCK_CALL.test(l) && !U0.test(l)) early.push({ line: abs(idx), kind: 'other-lock', text: l.trim().slice(0, 170) })
    }
    const entry = {
      file, line: fn.start + 1, name: fn.name, exported: fn.exported,
      scope: fn.method ? `method ${fn.className}` : 'function',
      firstU0Line: firstU0Idx >= 0 ? abs(firstU0Idx) : null,
      hasFresh: FRESH.test(body.join('\n')),
      usesF3: F3.test(body.join('\n')),
      callsRowLockHelper: ROW_LOCK_CALL.test(body.filter((l, idx) => !DECLARATION_LINE.test(l) && !COMMENT_LINE.test(l)).join('\n')),
      locks: lockLines, early,
    }
    out.push(entry)
    if (early.length) flagged.push(entry)
  }
}

const fmt = (e) => `${e.file}:${e.line} ${e.exported ? 'PUBLIC' : 'internal'} ${e.scope}.${e.name} firstU0=${e.firstU0Line ?? 'NONE'}\n` +
  e.locks.map(l => `    lock  L${l.line}: ${l.text}`).join('\n') +
  (e.early.length ? '\n' + e.early.map(x => `    EARLY L${x.line} [${x.kind}]: ${x.text}`).join('\n') : '')
const report = [
  `DL-A FINAL STATIC LOCK-ORDER INVENTORY (${files.length} files, ${out.length} functions with lock sites, ${flagged.length} functions with early mutation/lock before first U0)`,
  '',
  '=== F3 USERS WITHOUT A FRESH-U1 U0 CALL IN THE SAME FUNCTION (internal helper vs public freshness gap) ===',
  ...out.filter(e => e.usesF3 && !e.hasFresh).map(e => `${e.file}:${e.line} ${e.exported ? 'PUBLIC' : 'internal'} ${e.scope}.${e.name}`),
  '',
  '=== FUNCTIONS CALLING ROW-LOCK HELPERS WITHOUT ANY U0 CALL IN THE SAME FUNCTION (review for reverse order) ===',
  ...out.filter(e => e.callsRowLockHelper && e.firstU0Line === null).map(e => `${e.file}:${e.line} ${e.exported ? 'PUBLIC' : 'internal'} ${e.scope}.${e.name}`),
  '',
  '=== FLAGGED: mutations/row locks/other locks BEFORE the first U0 call in the same function (review list, not proof) ===',
  ...flagged.map(fmt),
  '',
  '=== ALL LOCK SITES (public and internal) ===',
  ...out.map(fmt),
].join('\n') + '\n'
writeFileSync(join(process.cwd(), '..', '..', '.session', 'dl-a-final-inventory.txt'), report, 'utf8')
console.log(report.split('\n').slice(0, 2).join('\n'))
console.log(`FUNCTIONS_WITH_LOCKS=${out.length} FLAGGED=${flagged.length}`)
console.log('FLAGGED SUMMARY:')
for (const e of flagged) console.log(`  ${e.file}:${e.line} ${e.exported ? 'PUBLIC' : 'internal'} ${e.scope}.${e.name} early=${e.early.length} firstU0=${e.firstU0Line ?? 'NONE'}`)
console.log('PUBLIC_ENTRIES:')
for (const e of out.filter(x => x.exported)) console.log(`  ${e.file}:${e.line} ${e.scope}.${e.name} firstU0=${e.firstU0Line ?? 'NONE'} locks=${e.locks.length}`)
