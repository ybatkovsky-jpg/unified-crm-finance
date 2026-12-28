import { randomUUID, randomInt, createHash } from 'node:crypto'
import type { LearningProgram, Prisma } from '@prisma/client'
import { prisma } from '@/lib/db/prisma'
import { lockUserAdministration, hasLiveLeadership } from '@/lib/auth/user-mutation'
import { auditTask } from '@/lib/db/task-audit'
import { ConflictError, NotFoundError, ValidationError } from '@/lib/db/errors'
import { parseProgram, progress, scoreAttempt, validateAnswer, type LearningMaterial, type LearningQuestion } from '@/lib/learning/program'
import { learningModuleEnabled } from '@/lib/auth/pilot-scope'

type Tx = Prisma.TransactionClient
/** REL-03-FIX-01: LMS excluded from the first pilot — fail closed unless explicitly enabled. */
function ensureLearningEnabled() {
  if (!learningModuleEnabled()) throw new NotFoundError('Обучение недоступно.')
}
const materials = (program: LearningProgram) => program.materials as unknown as LearningMaterial[]
const questions = (program: LearningProgram) => program.questions as unknown as LearningQuestion[]

async function notify(tx: Tx, userId: string, title: string, message: string, key: string) {
  await tx.notification.create({ data: {
    id: randomUUID(), userId, title, message, type: 'learning', link: '/learning', dedupeKey: key,
  } })
}

async function createAssignment(tx: Tx, userId: string, actorId: string, program: LearningProgram) {
  const taskId = 'learning:' + randomUUID()
  const dueAt = new Date(Date.now() + program.dueDays * 86400000)
  const task = await tx.task.create({ data: {
    id: taskId, title: 'Обязательное обучение и аттестация — ' + program.title,
    description: 'Откройте раздел «База знаний и обучение» (/learning), изучите материалы и сдайте тест.',
    type: 'general', priority: 'high', assigneeId: userId, createdBy: actorId, dueDate: dueAt, reminderOffsets: program.reminderOffsets ?? [], updatedAt: new Date(),
  } })
  await auditTask(tx, actorId, "learning_assign", null, task)
  await tx.learningAssignment.create({ data: { userId, programId: program.id, taskId, dueAt } })
  await notify(tx, userId, 'Назначено обучение', program.title, taskId)
}

/** Only the newest published revision of each matching course is assigned. */
export async function assignPublishedPrograms(tx: Tx, userId: string, actorId: string) {
  if (!learningModuleEnabled()) return 0
  await lockUserAdministration(tx)
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`
  const user = await tx.user.findUnique({ where: { id: userId }, include: { UserRole: { include: { Role: true } } } })
  if (!user || !user.isActive || user.deletedAt) return 0
  const roles = user.UserRole.map(role => role.Role.code)
  const published = await tx.learningProgram.findMany({
    where: { publishedAt: { not: null } }, orderBy: [{ code: 'asc' }, { version: 'desc' }],
  })
  const latest = new Map<string, LearningProgram>()
  for (const program of published) if (!latest.has(program.code)) latest.set(program.code, program)
  let count = 0
  for (const program of latest.values()) {
    if (program.retiredAt || !program.roleCodes.some(role => roles.includes(role))) continue
    if (await tx.learningAssignment.findUnique({ where: { userId_programId: { userId, programId: program.id } } })) continue
    await createAssignment(tx, userId, actorId, program)
    count++
  }
  return count
}

export const BULK_ASSIGN_LIMIT = 50

// Called inside the same leadership lock and transaction as publication and retirement.
export async function assignFunctionProgram(tx: Tx, actorId: string, functionId: string, programId: string,
  preview: boolean, expected: unknown) {
  ensureLearningEnabled()
  const fn = await tx.orgFunction.findFirst({
    where: { id: functionId, deletedAt: null, Department: { deletedAt: null } },
    select: { profile: { select: { programCodes: true } } },
  })
  const program = await tx.learningProgram.findUnique({ where: { id: programId } })
  if (!program?.publishedAt || program.retiredAt || !fn?.profile?.programCodes.includes(program.code))
    throw new NotFoundError('Действующая программа не привязана к функции.')
  if (await tx.learningProgram.findFirst({ where: { code: program.code, version: { gt: program.version }, publishedAt: { not: null } } }))
    throw new ConflictError('Опубликована новая редакция. Обновите страницу.')
  const users = await tx.user.findMany({
    where: { isActive: true, deletedAt: null, FunctionAssignment: { some: { functionId } } },
    select: { id: true, name: true, UserRole: { select: { Role: { select: { code: true } } } },
      LearningAssignment: { where: { programId }, select: { id: true } } },
    orderBy: { id: 'asc' },
  })
  const recipients = users.map(user => ({
    id: user.id, name: user.name,
    reason: user.LearningAssignment.length ? 'Уже назначено' :
      user.UserRole.some(r => program.roleCodes.includes(r.Role.code)) ? null : 'Роль не подходит',
  }))
  const ids = recipients.filter(r => !r.reason).map(r => r.id)
  if (!preview) {
    if (!Array.isArray(expected) || !ids.length || ids.length !== expected.length || ids.some((id,i) => expected[i] !== id))
      throw new ConflictError('Список получателей изменился. Проверьте его повторно.')
    if (ids.length > BULK_ASSIGN_LIMIT) throw new ValidationError('За один раз можно назначить обучение 50 сотрудникам.')
    for (const id of ids) await createAssignment(tx, id, actorId, program)
    await tx.auditLog.create({ data: { id: randomUUID(), entityType: 'learning_program', entityId: programId,
      action: 'assign_function', userId: actorId, changes: { functionId, assignedCount: ids.length } } })
  }
  return { version: program.version, recipients, count: ids.length, limit: BULK_ASSIGN_LIMIT }
}

export function parseBulkUserIds(input: unknown): string[] {
  if (!Array.isArray(input) || input.length === 0 || input.length > BULK_ASSIGN_LIMIT ||
      !input.every(id => typeof id === 'string' && id.length > 0 && id.length <= 128 && id.trim() === id) ||
      new Set(input).size !== input.length) throw new ValidationError('Выберите от 1 до 50 разных сотрудников.')
  return [...input].sort()
}

/** Caller owns a single transaction; no partial commits. */
export async function bulkAssign(tx: Tx, input: unknown, actorId: string, preview: boolean) {
  ensureLearningEnabled()
  const ids = parseBulkUserIds(input)
  await lockUserAdministration(tx)
  const users = await tx.user.findMany({ where: { id: { in: ids }, isActive: true, deletedAt: null },
    include: { UserRole: { include: { Role: true } } } })
  if (users.length !== ids.length) throw new ValidationError('Состав сотрудников изменился. Обновите список.')
  const published = await tx.learningProgram.findMany({
    where: { publishedAt: { not: null } }, orderBy: [{ code: 'asc' }, { version: 'desc' }],
  })
  const latest = new Map<string, LearningProgram>()
  for (const program of published) if (!latest.has(program.code)) latest.set(program.code, program)
  const existing = await tx.learningAssignment.findMany({ where: { userId: { in: ids }, programId: { in: [...latest.values()].map(p => p.id) } },
    select: { userId: true, programId: true } })
  const rows = []
  for (const id of ids) {
    const user = users.find(u => u.id === id)!
    const eligible = [...latest.values()].filter(p => !p.retiredAt && p.roleCodes.some(role => user.UserRole.some(r => r.Role.code === role)))
    const pending = eligible.filter(p => !existing.some(a => a.userId === id && a.programId === p.id)).length
    const assigned = preview ? pending : await assignPublishedPrograms(tx, id, actorId)
    if (!preview && assigned !== pending) throw new ConflictError('Состав назначений изменился. Повторите просмотр.')
    rows.push({ userId: id, name: user.name, assigned, skipped: eligible.length - assigned })
  }
  return { users: rows, assigned: rows.reduce((sum, row) => sum + row.assigned, 0),
    skipped: rows.reduce((sum, row) => sum + row.skipped, 0),
    usersWithoutNew: rows.filter(row => row.assigned === 0).length }
}

export function assignmentDiscrepancy(completedAt: Date | null, task: { status: string; deletedAt: Date | null } | null) {
  if (!task || task.deletedAt) return 'task_missing_or_deleted'
  if (completedAt && task.status !== 'done') return 'completed_task_open'
  if (!completedAt && task.status === 'done') return 'open_task_done'
  return null
}

export async function saveProgram(tx: Tx, input: unknown, actorId: string) {
  ensureLearningEnabled()
  const validated = parseProgram(input)
  const created = await tx.learningProgram.create({ data: {
    ...validated,
    materials: validated.materials as unknown as Prisma.InputJsonValue,
    questions: validated.questions as unknown as Prisma.InputJsonValue,
    createdBy: actorId,
  }, select: { id: true, code: true, version: true, title: true } })
  await tx.auditLog.create({ data: { id: randomUUID(), userId: actorId, entityType: "learning_program", entityId: created.id, action: "create_draft" } })
  return created
}

async function candidates(tx: Tx, program: LearningProgram) {
  return tx.user.findMany({ where: {
    isActive: true, deletedAt: null, UserRole: { some: { Role: { code: { in: program.roleCodes } } } },
    LearningAssignment: { none: { programId: program.id } },
  }, select: { id: true }, orderBy: { id: 'asc' } })
}

export async function previewPublication(tx: Tx, id: string) {
  ensureLearningEnabled()
  const program = await tx.learningProgram.findUnique({ where: { id } })
  if (!program) throw new NotFoundError('Редакция не найдена.')
  return (await candidates(tx, program)).length
}

export async function publishProgram(tx: Tx, id: string, actorId: string, expectedCount?: number) {
  ensureLearningEnabled()
  await lockUserAdministration(tx)
  const program = await tx.learningProgram.findUnique({ where: { id } })
  if (!program || program.publishedAt || program.retiredAt) throw new ConflictError('Редакция уже опубликована или не найдена.')
  if (await tx.learningProgram.findFirst({ where: { code: program.code, version: { gt: program.version }, publishedAt: { not: null } } })) {
    throw new ConflictError('Уже опубликована более новая редакция.')
  }
  const users = expectedCount === undefined ? [] : await candidates(tx, program)
  if (expectedCount !== undefined && users.length !== expectedCount) {
    throw new ConflictError('Число сотрудников изменилось. Повторите предварительный просмотр.')
  }
  await tx.learningProgram.update({ where: { id }, data: { publishedAt: new Date() } })
  for (const candidate of users) {
    await tx.$queryRaw`SELECT id FROM "User" WHERE id=${candidate.id} FOR UPDATE`
    const user = await tx.user.findUnique({ where: { id: candidate.id }, include: { UserRole: { include: { Role: true } } } })
    if (!user || !user.isActive || user.deletedAt || !user.UserRole.some(role => program.roleCodes.includes(role.Role.code)) ||
      await tx.learningAssignment.findUnique({ where: { userId_programId: { userId: candidate.id, programId: program.id } } })) {
      throw new ConflictError('Состав сотрудников изменился. Повторите предварительный просмотр.')
    }
    await createAssignment(tx, candidate.id, actorId, program)
  }
  await tx.auditLog.create({ data: { id: randomUUID(), userId: actorId, entityType: 'learning_program', entityId: id,
    action: 'publish', changes: { assignedCount: users.length } } })
  return users.length
}

export async function learningOverview(userId: string, roles: string[], leadership: boolean) {
  ensureLearningEnabled()
  const own = await prisma.learningAssignment.findMany({
    where: { userId }, include: { program: true, attempts: { orderBy: { number: 'asc' } } }, orderBy: { createdAt: 'desc' },
  })
  const published = await prisma.learningProgram.findMany({
    where: { publishedAt: { not: null } }, orderBy: [{ code: 'asc' }, { version: 'desc' }],
  })
  const latest = new Map<string, LearningProgram>()
  for (const program of published) if (!latest.has(program.code)) latest.set(program.code, program)
  return {
    catalog: [...latest.values()].filter(program => !program.retiredAt && (leadership || program.roleCodes.some(role => roles.includes(role))))
      .map(program => ({ id: program.id, title: program.title, version: program.version, materials: materials(program) })),
    assignments: own.map(({ program, attempts, ...assignment }) => ({
      ...assignment, title: program.title, version: program.version, retiredAt: program.retiredAt, retiredReason: program.retiredReason,
      roleAllowed: program.roleCodes.some(role => roles.includes(role)),
      materials: program.roleCodes.some(role => roles.includes(role)) ? materials(program) : [],
      maxAttempts: program.maxAttempts, cooldownMin: program.cooldownMin,
      progress: progress(materials(program).map(material => material.id), assignment.acknowledged),
      attempts: attempts.map(({ id, number, score, passed, submittedAt, startedAt }) => ({ id, number, score, passed, submittedAt, startedAt })),
    })),
    management: leadership ? {
      programs: await prisma.learningProgram.findMany({ select: { id: true, code: true, title: true, version: true, roleCodes: true, publishedAt: true, retiredAt: true, retiredReason: true, reminderOffsets: true } }),
      users: await prisma.user.findMany({ where: { isActive: true, deletedAt: null }, select: { id: true, name: true, UserRole: { select: { Role: { select: { code: true } } } } } }),
      results: await prisma.learningAssignment.findMany({ include: { user: { select: { name: true } }, program: { select: { title: true, retiredAt: true, version: true } },
        task: { select: { status: true, deletedAt: true } }, attempts: { orderBy: { number: 'asc' }, select: { number: true, score: true, passed: true, submittedAt: true } } }, orderBy: { createdAt: 'desc' } }).then(results => results.map(result => ({ ...result, discrepancy: assignmentDiscrepancy(result.completedAt, result.task) }))),
    } : undefined,
  }
}

async function ownAssignment(tx: Tx, id: string, userId: string) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`
  const user = await tx.user.findUnique({ where: { id: userId }, include: { UserRole: { include: { Role: true } } } })
  await tx.$queryRaw`SELECT id FROM "LearningAssignment" WHERE id=${id} AND "userId"=${userId} FOR UPDATE`
  await tx.$queryRaw`SELECT id FROM "LearningProgram" WHERE id IN
    (SELECT "programId" FROM "LearningAssignment" WHERE id=${id} AND "userId"=${userId}) FOR SHARE`
  const assignment = await tx.learningAssignment.findFirst({ where: { id, userId }, include: { program: true } })
  if (!assignment || assignment.program.retiredAt || !user?.isActive || user.deletedAt || !user.UserRole.some(role => assignment.program.roleCodes.includes(role.Role.code))) throw new NotFoundError('Назначение не найдено или недоступно текущей роли.')
  return assignment
}

function transaction<T>(callback: (tx: Tx) => Promise<T>) {
  return prisma.$transaction(tx => callback(tx as unknown as Tx))
}

export function acknowledge(id: string, userId: string, materialId: string) {
  ensureLearningEnabled()
  return transaction(async tx => {
    const assignment = await ownAssignment(tx, id, userId)
    if (!materials(assignment.program).some(material => material.id === materialId)) throw new NotFoundError('Материал не найден.')
    if (!assignment.acknowledged.includes(materialId)) {
      await tx.learningAssignment.update({ where: { id }, data: { acknowledged: { push: materialId } } })
      await tx.auditLog.create({ data: { id: randomUUID(), userId, entityType: 'learning_assignment', entityId: id, action: 'acknowledge', changes: { materialId, programId: assignment.program.id, version: assignment.program.version } } })
    }
  })
}

function shuffle<T>(values: T[]): T[] {
  const copy = [...values]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

// Stable for the lifetime of an attempt; persisted answers use the displayed indices.
function optionOrder(attemptId: string, question: LearningQuestion) {
  return question.options.map((_, index) => ({
    index, key: createHash('sha256').update(attemptId + ':' + question.id + ':' + index).digest('hex'),
  })).sort((a, b) => a.key.localeCompare(b.key)).map(item => item.index)
}

export function startAttempt(id: string, userId: string) {
  ensureLearningEnabled()
  return transaction(async tx => {
    const assignment = await ownAssignment(tx, id, userId)
    if (assignment.completedAt) throw new ConflictError('Обучение уже завершено.')
    const program = assignment.program
    if (progress(materials(program).map(material => material.id), assignment.acknowledged) !== 100) {
      throw new ConflictError('Сначала подтвердите ознакомление со всеми материалами.')
    }
    const previous = await tx.learningAttempt.findMany({ where: { assignmentId: id }, orderBy: { number: 'desc' } })
    let attempt = previous[0]
    if (!attempt || attempt.submittedAt) {
      if (previous.length >= program.maxAttempts) throw new ConflictError('Попытки исчерпаны. Обратитесь к руководителю.')
      if (attempt?.submittedAt && Date.now() - attempt.submittedAt.getTime() < program.cooldownMin * 60000) {
        throw new ConflictError('Перерыв между попытками ещё не истёк.')
      }
      attempt = await tx.learningAttempt.create({ data: {
        assignmentId: id, number: previous.length + 1,
        questionIds: shuffle(questions(program).map(question => question.id)), answers: {},
      } })
    }
    const publicQuestions = attempt.questionIds.map(questionId => {
      const question = questions(program).find(q => q.id === questionId)!
      return question.type === 'matching'
        ? { id: question.id, prompt: question.prompt, type: 'matching' as const, options: question.options, right: optionOrder(attempt.id, question).map(index => question.right[index]) }
        : { id: question.id, prompt: question.prompt, type: question.type ?? 'choice', options: optionOrder(attempt.id, question).map(index => question.options[index]) }
    })
    return { id: attempt.id, number: attempt.number, questions: publicQuestions, answers: attempt.answers }
  })
}

export function saveAnswers(id: string, userId: string, attemptId: string, answers: unknown, submit: boolean) {
  ensureLearningEnabled()
  return transaction(async tx => {
    const assignment = await ownAssignment(tx, id, userId)
    const attempt = await tx.learningAttempt.findFirst({ where: { id: attemptId, assignmentId: id } })
    if (!attempt) throw new NotFoundError('Попытка не найдена.')
    if (attempt.submittedAt) return { score: attempt.score, passed: attempt.passed }
    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) throw new ValidationError('Некорректные ответы.')
    const selected = questions(assignment.program).filter(question => attempt.questionIds.includes(question.id))
    for (const [questionId, answer] of Object.entries(answers)) {
      const question = selected.find(q => q.id === questionId)
      if (!question) throw new ValidationError('Некорректный ответ.')
      validateAnswer(question, answer, submit)
    }
    if (!submit) {
      await tx.learningAttempt.update({ where: { id: attemptId }, data: { answers: answers as Prisma.InputJsonValue } })
      return { saved: true }
    }
    const normalized = Object.fromEntries(Object.entries(answers).map(([questionId, answer]) => {
      const question = selected.find(q => q.id === questionId)!
      const order = optionOrder(attempt.id, question)
      return [questionId, (answer as number[]).map(index => order[index])]
    }))
    const result = scoreAttempt(selected, normalized, assignment.program.passPercent)
    const now = new Date()
    await tx.learningAttempt.update({ where: { id: attemptId }, data: {
      answers: answers as Prisma.InputJsonValue, score: result.score, passed: result.passed, submittedAt: now,
    } })
    if (result.passed) {
      await tx.learningAssignment.update({ where: { id }, data: { completedAt: now } })
      const before = await tx.task.findUniqueOrThrow({ where: { id: assignment.taskId } })
      const task = await tx.task.update({ where: { id: assignment.taskId }, data: { status: 'done', completedAt: now, updatedAt: now } })
      await auditTask(tx, userId, 'learning_complete', before, task)
    }
    await tx.auditLog.create({data: { id: randomUUID(), userId, entityType: 'learning_attempt', entityId: attemptId, action: 'submit', changes: { score: result.score, passed: result.passed } }})
    await notify(tx, userId, result.passed ? 'Тест сдан' : 'Тест не сдан', assignment.program.title, attemptId + ":result")
    if (!result.passed && attempt.number >= assignment.program.maxAttempts) {
      const leaders = await tx.user.findMany({ where: { isActive: true, deletedAt: null,
        UserRole: { some: { Role: { code: { in: ['admin', 'director'] } } } } }, select: { id: true } })
      for (const leader of leaders) await notify(tx, leader.id, 'Исчерпаны попытки обучения', assignment.program.title, attemptId + ":exhausted")
    }
    return { ...result, incorrect: result.incorrect.map(item => result.passed || attempt.number >= assignment.program.maxAttempts ? item : { id: item.id, materialId: item.materialId }) }
  })
}

export async function retireProgram(id:string,actorId:string,reason:string){
 ensureLearningEnabled()
 if(typeof reason!=='string'||!reason.trim()||reason.length>4000)throw new ValidationError('Укажите причину отмены редакции')
 return transaction(async tx=>{
 await lockUserAdministration(tx)
 if(!await hasLiveLeadership(tx,actorId))throw new NotFoundError('Редакция недоступна')
 await tx.$queryRaw`SELECT id FROM "LearningProgram" WHERE id=${id} FOR UPDATE`
 const program=await tx.learningProgram.findUnique({where:{id}})
 if(!program?.publishedAt)throw new NotFoundError('Редакция не найдена')
 if(program.retiredAt)return
 const now=new Date()
 await tx.learningProgram.update({where:{id},data:{retiredAt:now,retiredReason:reason.trim()}})
 const assignments=await tx.learningAssignment.findMany({where:{programId:id},include:{task:true}})
 for(const a of assignments){
   if(!a.completedAt && a.task && !a.task.deletedAt && !['done','cancelled'].includes(a.task.status)){
     const cancelled=await tx.task.update({where:{id:a.taskId},data:{status:'cancelled',updatedAt:now}})
     await auditTask(tx,actorId,'learning_retire',a.task,cancelled,undefined,reason.trim())
   }
   await notify(tx,a.userId,'Редакция обучения отменена',program.title+' — подтвердите ознакомление',a.id+':retired')
 }
 await tx.auditLog.create({data:{id:randomUUID(),userId:actorId,entityType:'learning_program',entityId:id,action:'retire',changes:{reason:reason.trim()}}})
 })
}
export async function acknowledgeRetirement(id:string,userId:string){
 ensureLearningEnabled()
 return transaction(async tx=>{
 await tx.$queryRaw`SELECT id FROM "LearningAssignment" WHERE id=${id} AND "userId"=${userId} FOR UPDATE`
 const a=await tx.learningAssignment.findFirst({where:{id,userId},include:{program:true}})
 if(!a?.program.retiredAt)throw new NotFoundError('Отмена недоступна')
 if(!a.retirementAcknowledgedAt)await tx.learningAssignment.update({where:{id},data:{retirementAcknowledgedAt:new Date()}})
 })
}
