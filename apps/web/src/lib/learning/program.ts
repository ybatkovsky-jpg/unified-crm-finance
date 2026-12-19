import { validSourceRefs } from './source-refs.mjs'
import { ValidationError } from '@/lib/db/errors'
import { isRoleCode } from '@/lib/auth/roles'

export interface LearningMaterial {
  sourceRefs?: { path: string; sha256: string | null }[]
  id: string
  title: string
  path: string
  category: string
  content: string
}

interface QuestionBase {
  id: string
  materialId: string
  prompt: string
  options: string[]
  correct: number[]
  explanation: string
  critical: boolean
}

export type LearningQuestion = QuestionBase & (
  { type?: 'choice'; right?: never } |
  { type: 'ordering'; right?: never } |
  { type: 'matching'; right: string[] }
)

export function validateAnswer(question: LearningQuestion, answer: unknown, complete: boolean): asserts answer is number[] {
  if (!Array.isArray(answer) || answer.length > question.options.length ||
      (complete && (!answer.length || (question.type !== undefined && question.type !== 'choice' && answer.length !== question.options.length))) ||
      !answer.every(index => integer(index, 0, question.options.length - 1) || (!complete && question.type === 'matching' && index === -1)) ||
      new Set(answer.filter(index => index !== -1)).size !== answer.filter(index => index !== -1).length) {
    throw new ValidationError('Проверьте ответы на вопросы.')
  }
}

export interface ProgramInput {
  code: string
  version: number
  title: string
  roleCodes: string[]
  materials: LearningMaterial[]
  questions: LearningQuestion[]
  passPercent: number
  maxAttempts: number
  cooldownMin: number
  dueDays: number
  reminderOffsets: number[]
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonempty(value: unknown, max = 5000): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

function integer(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
}

export function parseProgram(value: unknown): ProgramInput {
  if (!record(value) || !nonempty(value.code, 80) || !/^[a-z0-9-]+$/.test(value.code) ||
    !integer(value.version, 1, 100000) || !nonempty(value.title, 200) ||
    !Array.isArray(value.roleCodes) || value.roleCodes.length === 0 ||
    !value.roleCodes.every(role => typeof role === 'string' && isRoleCode(role)) ||
    !integer(value.passPercent, 1, 100) || !integer(value.maxAttempts, 1, 50) ||
    !integer(value.cooldownMin, 0, 10080) || !integer(value.dueDays, 1, 365) ||
    !Array.isArray(value.materials) || value.materials.length === 0 || value.materials.length > 100 ||
    !Array.isArray(value.questions) || value.questions.length === 0 || value.questions.length > 500) {
    throw new ValidationError('Проверьте параметры программы, роли, материалы и вопросы.')
  }
  const reminderOffsets = value.reminderOffsets === undefined ? [] : value.reminderOffsets
  if (!Array.isArray(reminderOffsets) || !reminderOffsets.every(offset => integer(offset, 1, 43200)) ||
      new Set(reminderOffsets).size !== reminderOffsets.length) {
    throw new ValidationError('Напоминания: уникальные целые минуты от 1 до 43200.')
  }
  const materials: LearningMaterial[] = value.materials.map(material => {
    if (!record(material) || !nonempty(material.id, 80) || !nonempty(material.title, 200) ||
      !nonempty(material.category, 100) || !nonempty(material.content, 50000) ||
      !nonempty(material.path, 200) || material.path.startsWith("//") || !/^\/[a-z0-9/-]+$/.test(material.path)) {
      throw new ValidationError('Некорректный материал программы.')
    }
    const { sourceRefs } = material
    if (sourceRefs !== undefined && !validSourceRefs(sourceRefs)) {
      throw new ValidationError('Проверьте ссылки на исходный код материала.')
    }
    return { ...(sourceRefs === undefined ? {} : { sourceRefs }), id: material.id, title: material.title, category: material.category, content: material.content, path: material.path }
  })
  const ids = new Set(materials.map(material => material.id))
  const questions: LearningQuestion[] = value.questions.map(question => {
    if (!record(question) || !nonempty(question.id, 80) || !nonempty(question.materialId, 80) || !ids.has(question.materialId) ||
      !nonempty(question.prompt, 1000) || ![undefined, 'choice', 'ordering', 'matching'].includes(question.type as string | undefined) ||
      Object.keys(question).some(key => !['id','materialId','prompt','options','correct','explanation','critical','type', ...(question.type === 'matching' ? ['right'] : [])].includes(key)) || !Array.isArray(question.options) ||
      question.options.length < 2 || question.options.length > 10 || !question.options.every(option => nonempty(option, 1000)) || new Set(question.options.map(option => option.trim())).size !== question.options.length ||
      !Array.isArray(question.correct) || question.correct.length === 0 ||
      !question.correct.every(index => integer(index, 0, (question.options as unknown[]).length - 1)) ||
      new Set(question.correct).size !== question.correct.length ||
      !nonempty(question.explanation, 2000) || typeof question.critical !== 'boolean') {
      throw new ValidationError('Некорректный вопрос или ключ ответа.')
    }
    const base = { id: question.id, materialId: question.materialId, prompt: question.prompt, options: question.options,
      correct: question.correct, explanation: question.explanation, critical: question.critical }
    if (question.type === 'ordering' || question.type === 'matching') {
      if (base.correct.length !== base.options.length) throw new ValidationError('Неполный ключ ответа.')
      if (question.type === 'matching') {
        if (!Array.isArray(question.right) || question.right.length !== base.options.length ||
          !question.right.every(item => nonempty(item, 1000)) || new Set(question.right.map(item => item.trim())).size !== question.right.length)
          throw new ValidationError('Некорректные элементы сопоставления.')
        return { ...base, type: 'matching', right: question.right }
      }
      return { ...base, type: 'ordering' }
    }
    return question.type === 'choice' ? { ...base, type: 'choice' } : base
  })
  if (ids.size !== materials.length || new Set(questions.map(q => q.id)).size !== questions.length ||
    materials.some(material => !questions.some(question => question.materialId === material.id))) {
    throw new ValidationError('Идентификаторы должны быть уникальны; для каждого материала необходим вопрос.')
  }
  return { code: value.code, version: value.version, title: value.title, roleCodes: [...new Set(value.roleCodes)],
    materials, questions, passPercent: value.passPercent, maxAttempts: value.maxAttempts,
    cooldownMin: value.cooldownMin, dueDays: value.dueDays, reminderOffsets: [...reminderOffsets] }
}

export function scoreAttempt(questions: LearningQuestion[], answers: unknown, passPercent: number) {
  if (!record(answers) || Object.keys(answers).length !== questions.length) {
    throw new ValidationError('Ответьте на все вопросы.')
  }
  const incorrect = questions.filter(question => {
    const answer = answers[question.id]
    validateAnswer(question, answer, true)
    return answer.length !== question.correct.length || (question.type === 'ordering' || question.type === 'matching'
      ? question.correct.some((index, position) => answer[position] !== index)
      : question.correct.some(index => !answer.includes(index)))
  })
  const score = Math.floor((questions.length - incorrect.length) * 100 / questions.length)
  return { score, passed: score >= passPercent && !incorrect.some(question => question.critical),
    incorrect: incorrect.map(({ id, materialId, explanation }) => ({ id, materialId, explanation })) }
}

export function progress(materialIds: string[], acknowledged: string[]): number {
  return materialIds.length ? Math.floor(materialIds.filter(id => acknowledged.includes(id)).length * 100 / materialIds.length) : 0
}

export const isLearningTask = (id: string) => id.startsWith('learning:')
