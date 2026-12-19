import { describe, expect, it, vi } from 'vitest'
import type { Prisma } from '@prisma/client'
import v1 from '@/lib/learning/sales-draft.json'
import v2 from '@/lib/learning/sales-draft-v2.json'
import { parseProgram } from '@/lib/learning/program'
vi.mock('@/lib/db/prisma', () => ({ prisma: {} }))
vi.mock('@/lib/db/task-audit', () => ({ auditTask: vi.fn() }))
import { saveProgram } from '@/lib/db/learning'

describe('sales revision two draft', () => {
  it('preserves revision one content and adds six questions', () => {
    const program = parseProgram(v2)
    expect(program.version).toBe(2)
    expect(program.code).toBe(v1.code)
    const original = program.materials.slice(0, v1.materials.length)
    expect(original.map(({ sourceRefs: _refs, ...content }) => content)).toEqual(v1.materials)
    expect(program.materials.map(m => m.sourceRefs)).toEqual(v2.materials.map(m => m.sourceRefs))
    expect(program.questions.slice(0, v1.questions.length)).toEqual(v1.questions)
    expect(program.materials).toHaveLength(5)
    expect(program.questions).toHaveLength(17)
    expect(program.questions.filter(q => q.critical)).toHaveLength(6)
  })
  it('creates a draft without publishing or assigning it', async () => {
    const create = vi.fn().mockResolvedValue({ id: 'v2', version: 2 })
    const audit = vi.fn().mockResolvedValue({})
    const tx = { learningProgram: { create }, auditLog: { create: audit } } as unknown as Prisma.TransactionClient
    await saveProgram(tx, v2, 'leader')
    expect(create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ version: 2, createdBy: 'leader' }) }))
    expect(create.mock.calls[0][0].data.materials).toEqual(v2.materials)
    expect(create.mock.calls[0][0].data).not.toHaveProperty('publishedAt')
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ action: 'create_draft' }) }))
  })
})
