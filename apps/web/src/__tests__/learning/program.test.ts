import { describe, expect, it } from 'vitest'
import draft from '@/lib/learning/sales-draft.json'
import { parseProgram, progress, scoreAttempt, isLearningTask } from '@/lib/learning/program'

describe('learning program', () => {
  const program = parseProgram(draft)
  const answers = Object.fromEntries(program.questions.map(q => [q.id, q.correct]))
  it('validates the draft and requires questions for every material', () => {
    expect(program.materials).toHaveLength(3)
    expect(() => parseProgram({ ...draft, questions: draft.questions.filter(q => q.materialId !== draft.materials[0].id) })).toThrow()
    expect(() => parseProgram({ ...draft, roleCodes: ['invented'] })).toThrow()
  })
  it('calculates progress using only required identifiers', () => {
    expect(progress(['a', 'b', 'c'], ['a', 'a', 'fake'])).toBe(33)
    expect(progress(['a', 'b'], ['a', 'b'])).toBe(100)
  })
  it('calculates correct and critical results on server', () => {
    expect(scoreAttempt(program.questions, answers, 85)).toMatchObject({ score: 100, passed: true })
    expect(scoreAttempt(program.questions, { ...answers, 'sales-deal-4': [0] }, 85)).toMatchObject({ score: 90, passed: false })
  })
  it('rejects incomplete or invalid answers', () => {
    expect(() => scoreAttempt(program.questions, {}, 85)).toThrow()
    expect(() => scoreAttempt(program.questions, { ...answers, 'sales-deal-4': [99] }, 85)).toThrow()
  })
  it('detects protected task identity without changing normal tasks', () => {
    expect(isLearningTask('learning:123')).toBe(true)
    expect(isLearningTask('123')).toBe(false)
  })
})
