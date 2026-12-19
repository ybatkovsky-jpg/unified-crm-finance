import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ValidationError } from '@/lib/db/errors'
import { parseProgram } from '@/lib/learning/program'
import legacy from '@/lib/learning/sales-draft.json'

const ref = { path: 'src/app/(app)/projects/[id]/page.tsx', sha256: 'a0'.repeat(32) }
const parse = (sourceRefs: unknown) => parseProgram({
  ...legacy, materials: legacy.materials.map((m, i) => i ? m : { ...m, sourceRefs }),
})

describe('learning source references', () => {
  it('preserves legacy materials and accepts nullable hashes and up to 20 files', () => {
    expect(parseProgram(legacy).materials[0]).not.toHaveProperty('sourceRefs')
    const refs = [ref, ...Array.from({ length: 19 }, (_, i) => ({ path: 'src/' + i, sha256: null }))]
    expect(parse(refs).materials[0].sourceRefs).toEqual(refs)
    expect(parse([]).materials[0].sourceRefs).toEqual([])
  })

  it.each(['', '/tmp/code', 'C:/code', 'C:\\code', '..', 'src/../file', 'src\\..\\file', 'src//file', './file'])(
    'rejects invalid path %j', path => {
      expect(() => parse([{ ...ref, path }])).toThrow(ValidationError)
    })

  it.each([null, ref, [null], [{ path: ref.path }], [ref, { ...ref, sha256: null }],
    Array.from({ length: 21 }, (_, i) => ({ ...ref, path: 'src/' + i })),
    ...['', 'a'.repeat(63), 'F'.repeat(64), 'x'.repeat(64), 1].map(sha256 => [{ ...ref, sha256 }]),
  ].map(value => ({ value })))('rejects invalid refs %#', ({ value }) => {
    expect(() => parse(value)).toThrow(ValidationError)
  })

  it('checks both draft locations, reports drift and updates only after all files resolve', () => {
    const dir = mkdtempSync(join(tmpdir(), 'learning-'))
    try {
      const learning = join(dir, 'src/lib/learning')
      mkdirSync(join(learning, 'drafts'), { recursive: true })
      mkdirSync(join(dir, 'scripts'))
      const script = 'scripts/lms-sources-check.mjs'
      copyFileSync(script, join(dir, script))
      copyFileSync('src/lib/learning/source-refs.mjs', join(learning, 'source-refs.mjs'))
      const run = (...args: string[]) => spawnSync(process.execPath, [script, ...args], { cwd: dir, encoding: 'utf8' })
      const sales = join(learning, 'sales-draft-v2.json')
      const role = join(learning, 'drafts/admin.json')
      for (const [file, code] of [[sales, 'sales'], [role, 'admin']]) {
        writeFileSync(file, JSON.stringify({ code, materials: [
          { id: 'm', sourceRefs: [{ path: code + '.ts', sha256: null }] },
        ] }))
        writeFileSync(join(dir, code + '.ts'), 'abc')
      }
      const initial = run()
      expect(initial.status).toBe(1)
      expect(initial.stderr).toContain('sales / m / sales.ts')
      expect(initial.stderr).toContain('admin / m / admin.ts')
      expect(run('--update').status).toBe(0)
      const before = readFileSync(sales, 'utf8')
      expect(before).toContain('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
      expect(before).toBe(JSON.stringify(JSON.parse(before), null, 2) + '\n')
      expect(run().status).toBe(0)
      writeFileSync(join(dir, 'sales.ts'), 'changed')
      expect(run().status).toBe(1)
      rmSync(join(dir, 'admin.ts'))
      expect(run().stderr).toContain('admin / m / admin.ts')
      expect(run('--update').status).toBe(1)
      expect(readFileSync(sales, 'utf8')).toBe(before)
      writeFileSync(join(dir, 'admin.ts'), 'abc')
      expect(run('--update').status).toBe(0)
      expect(run().status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
