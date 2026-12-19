import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ROLE_MATRIX, hasSection, pathToSection, type RoleCode } from '@/lib/auth/roles'
import { parseProgram } from '@/lib/learning/program'
import admin from '@/lib/learning/drafts/admin.json'
import director from '@/lib/learning/drafts/director.json'
import technologist from '@/lib/learning/drafts/technologist.json'
import supply from '@/lib/learning/drafts/supply.json'
import installer from '@/lib/learning/drafts/installer.json'
import accountant from '@/lib/learning/drafts/accountant.json'
import storekeeper from '@/lib/learning/drafts/storekeeper.json'
import sales from '@/lib/learning/sales-draft-v2.json'
import salesV1 from '@/lib/learning/sales-draft.json'

const drafts = { admin, director, technologist, supply, installer, accountant, storekeeper }
const current = { ...drafts, manager_designer: sales }

describe('role learning drafts', () => {
  it('covers every role with unique current program codes', () => {
    expect(Object.keys(current).sort()).toEqual(Object.keys(ROLE_MATRIX).sort())
    const codes = Object.values(current).map(p => p.code)
    expect(new Set(codes).size).toBe(codes.length)
    expect(salesV1.code).toBe(sales.code)
  })

  it.each(Object.entries(current))('validates %s content and routes', (role, raw) => {
    const program = parseProgram(raw)
    expect(program.roleCodes).toEqual([role])
    expect(program.title).toContain('(черновик)')
    expect(raw).not.toHaveProperty('publishedAt')
    expect(program.version).toBe(role === 'manager_designer' ? 2 : 1)
    expect(program.code).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
    expect(program.materials.length).toBeGreaterThanOrEqual(2)
    expect(program.questions.length).toBeGreaterThanOrEqual(4)
    expect(program.questions.some(q => q.critical)).toBe(true)
    expect([program.passPercent, program.maxAttempts, program.cooldownMin, program.dueDays]).toEqual([85, 3, 30, 7])
    for (const material of program.materials) {
      expect(program.questions.some(q => q.materialId === material.id)).toBe(true)
      const section = pathToSection(material.path)
      expect(section).not.toBeNull()
      if (section) expect(hasSection([role as RoleCode], section)).toBe(true)
      expect(existsSync(resolve(process.cwd(), 'src/app/(app)', material.path.slice(1), 'page.tsx'))).toBe(true)
    }
  })
})
