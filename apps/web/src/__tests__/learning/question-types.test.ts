import { describe, expect, it, vi } from 'vitest'
import draft from '@/lib/learning/sales-draft.json'
import { parseProgram, scoreAttempt, validateAnswer } from '@/lib/learning/program'
import { ValidationError } from '@/lib/db/errors'
const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn().mockResolvedValue([]),
  user: { findUnique: vi.fn() },
  learningAssignment: { findFirst: vi.fn() },
  learningAttempt: { findMany: vi.fn(), findFirst: vi.fn(), update: vi.fn() },
}))
vi.mock('@/lib/db/prisma', () => ({ prisma: { $transaction: (fn: (value: typeof tx) => unknown) => fn(tx) } }))
vi.mock('@/lib/db/task-audit', () => ({ auditTask: vi.fn() }))
import { startAttempt, saveAnswers } from '@/lib/db/learning'

const base = { ...draft.questions[0], options: ['A','B','C'], correct: [2,0,1], critical: true }
const ordering = { ...base, type: 'ordering' }
const matching = { ...base, type: 'matching', right: ['X','Y','Z'] }
const parse = (question: unknown) => parseProgram({ ...draft, questions: [question, ...draft.questions.slice(1)] }).questions[0]

describe('typed learning questions', () => {
  it.each([ordering, matching])('parses and scores $type in sequence', raw => {
    const q = parse(raw)
    expect(scoreAttempt([q], {[q.id]: [2,0,1]}, 85)).toMatchObject({score:100,passed:true})
    expect(scoreAttempt([q], {[q.id]: [0,1,2]}, 1)).toMatchObject({score:0,passed:false})
    expect(() => scoreAttempt([q], {[q.id]: [2,0]}, 85)).toThrow(ValidationError)
    expect(() => validateAnswer(q,[0,0],false)).toThrow(ValidationError)
  })
  it.each([
    {...ordering, correct:[0]}, {...ordering, options:['A','A','C']}, {...ordering, options:['A','','C']},
    {...ordering, right:['X','Y','Z']}, {...matching, right:['X','X','Z']}, {...matching, right:['X','Y']},
    {...matching, correct:[0,1,1]}, {...matching, extra:true}, {...base,type:'unknown'},
    {...base,type:'choice',correct:[]}, {...base,type:'choice',right:['X','Y','Z']},
  ])('rejects malformed question %#', raw => expect(() => parse(raw)).toThrow(ValidationError))
  it('preserves old choice shape and unordered scoring', () => {
    const q = parse(base)
    expect(q).not.toHaveProperty('type')
    expect(scoreAttempt([q], {[q.id]:[1,2,0]}, 85).passed).toBe(true)
  })
  it('keeps critical veto even when score meets threshold', () => {
    const q = parse(ordering)
    const other = {...parse(base),id:'other',critical:false}
    expect(scoreAttempt([q,other],{[q.id]:[0,1,2],other:[0,1,2]},50)).toMatchObject({score:50,passed:false})
  })
  it.each([ordering, matching])('saves and resumes $type without exposing key', async raw => {
    const q = parse(raw)
    const program = {...draft, questions:[q]}
    const attempt = {id:'attempt',number:1,questionIds:[q.id],answers:{},submittedAt:null}
    tx.user.findUnique.mockResolvedValue({isActive:true,deletedAt:null,UserRole:[{Role:{code:'manager_designer'}}]})
    tx.learningAssignment.findFirst.mockResolvedValue({completedAt:null,program,acknowledged:draft.materials.map(m=>m.id)})
    tx.learningAttempt.findMany.mockResolvedValue([attempt])
    tx.learningAttempt.findFirst.mockResolvedValue(attempt)
    const first = await startAttempt('a','u')
    expect(JSON.stringify(first)).not.toContain('"correct"')
    expect(JSON.stringify(first)).not.toContain('"explanation"')
    expect(first.questions[0].type).toBe(raw.type)
    const answers = {[q.id]:raw.type==='matching' ? [-1,0,-1] : [1,0]}
    await expect(saveAnswers('a','u','attempt',answers,false)).resolves.toEqual({saved:true})
    expect(tx.learningAttempt.update).toHaveBeenLastCalledWith({where:{id:'attempt'},data:{answers}})
    tx.learningAttempt.findMany.mockResolvedValue([{...attempt,answers}])
    const resumed = await startAttempt('a','u')
    expect(resumed.questions).toEqual(first.questions)
    expect(resumed.answers).toEqual(answers)
    await expect(saveAnswers('a','u','attempt',answers,true)).rejects.toThrow(ValidationError)
  })
})
