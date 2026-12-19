import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validSourceRefs } from '../src/lib/learning/source-refs.mjs'

const root = realpathSync(fileURLToPath(new URL('../', import.meta.url)))
const learning = 'src/lib/learning'
const update = process.argv.includes('--update')

// Resolve symlinks before reading sources or rewriting drafts.
function inside(path) {
  const resolved = realpathSync(join(root, path))
  if (!resolved.startsWith(root + sep)) throw new Error('Путь вне apps/web')
  return resolved
}

const drafts = [
  learning + '/sales-draft-v2.json',
  ...readdirSync(inside(learning + '/drafts')).filter(name => name.endsWith('.json'))
    .sort().map(name => learning + '/drafts/' + name),
]
const changes = new Map()
const problems = []
let checked = 0
for (const draft of drafts) {
  const file = inside(draft)
  const program = JSON.parse(readFileSync(file, 'utf8'))
  for (const material of program.materials) {
    const label = program.code + ' / ' + material.id
    if (material.sourceRefs === undefined) continue
    if (!validSourceRefs(material.sourceRefs)) {
      problems.push(label + ' — некорректные sourceRefs')
      continue
    }
    for (const ref of material.sourceRefs) {
      checked++
      let actual
      try {
        // Hash normalized LF text so a Windows checkout (autocrlf) matches the
        // hashes recorded from the repository blobs and checked on Linux CI.
        actual = createHash('sha256').update(readFileSync(inside(ref.path), 'utf8').replace(/\r\n/g, '\n')).digest('hex')
      } catch {
        problems.push(label + ' / ' + ref.path + ' — исходник недоступен')
        continue
      }
      if (ref.sha256 === actual) continue
      if (update) {
        ref.sha256 = actual
        changes.set(file, program)
      } else {
        problems.push(label + ' / ' + ref.path + (ref.sha256 === null ? ' — нет SHA-256' : ' — файл изменён'))
      }
    }
  }
}

if (problems.length) {
  console.error(problems.join('\n'))
  process.exitCode = 1
} else {
  for (const [file, program] of changes) writeFileSync(file, JSON.stringify(program, null, 2) + '\n')
  console.log(`Проверено ссылок: ${checked}. Обновлено черновиков: ${changes.size}.`)
}
