import { prisma } from './prisma'
import { ValidationError, ConflictError, NotFoundError } from './errors'
import { parsePeriod, workDay } from '@/lib/org/cover'

const activeUser = { isActive: true, deletedAt: null }
const activeFunction = { deletedAt: null, Department: { deletedAt: null } }
const person = { id: true, name: true }

async function catalog() {
  return prisma.learningProgram.findMany({
    where: { publishedAt: { not: null } },
    orderBy: [{ code: 'asc' }, { version: 'desc' }], distinct: ['code'],
    select: { id: true, code: true, title: true, roleCodes: true, retiredAt: true },
  })
}

export async function duties(userId: string, roles: string[], manage: boolean) {
  const today = workDay(new Date())
  const active = { cancelledAt: null, startsOn: { lte: today }, endsOn: { gte: today }, substituteId: userId }
  const scope = manage ? {} : { OR: [{ userId }, { covers: { some: active } }] }
  const [functions, programs, users] = await Promise.all([
    prisma.orgFunction.findMany({
      where: { ...activeFunction, ...(manage ? {} : { FunctionAssignment: { some: scope } }) },
      orderBy: [{ Department: { name: 'asc' } }, { name: 'asc' }],
      select: {
        id: true, name: true, description: true, Department: { select: { name: true } },
        profile: { select: { result: true, duties: true, programCodes: true } },
        FunctionAssignment: {
          where: { ...scope, User: activeUser },
          select: { id: true, role: true, User: { select: person }, covers: {
            where: manage ? { cancelledAt: null, endsOn: { gte: today } } : active,
            orderBy: { startsOn: 'asc' },
            select: { id: true, startsOn: true, endsOn: true, substitute: { select: person } },
          } },
        },
      },
    }),
    catalog(),
    manage ? prisma.user.findMany({ where: activeUser, select: person, orderBy: { name: 'asc' } }) : [],
  ])
  const visible = programs.filter(p => manage || (!p.retiredAt && p.roleCodes.some(r => roles.includes(r))))
  const codes = new Set(visible.map(p => p.code))
  const rows = functions.filter(f => manage || f.FunctionAssignment.length).map(f => ({
    id: f.id, name: f.name, department: f.Department.name, description: f.description,
    result: f.profile?.result ?? '', duties: f.profile?.duties ?? [],
    programCodes: f.profile?.programCodes.filter(code => codes.has(code)) ?? [],
    assignments: f.FunctionAssignment.map(a => ({
      id: a.id, role: a.role, name: a.User.name, userId: a.User.id, covers: a.covers,
    })),
  }))
  return {
    functions: rows, users, today: today.toISOString().slice(0,10),
    programs: visible.filter(p => manage || rows.some(f => f.programCodes.includes(p.code)))
      .map(({ id, code, title, retiredAt }) => ({ id, code, title, retired: Boolean(retiredAt) })),
  }
}

function required(value: unknown, max = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new ValidationError('Проверьте заполнение полей')
  return value.trim()
}

export async function changeDuties(actor: string, input: Record<string, unknown>) {
  if (input.action === 'profile') {
    const functionId = required(input.functionId)
    const result = required(input.result, 2000)
    if (!Array.isArray(input.duties) || !input.duties.length || input.duties.length > 100 ||
        !Array.isArray(input.programCodes) || input.programCodes.length > 100) {
      throw new ValidationError('Укажите от 1 до 100 обязанностей и до 100 программ')
    }
    const duties = input.duties.map(d => required(d, 1000))
    const programCodes = [...new Set(input.programCodes.map(code => required(code)))]
    if (!await prisma.orgFunction.findFirst({ where: { id: functionId, ...activeFunction } })) {
      throw new NotFoundError('Функция не найдена')
    }
    const programs = await catalog()
    if (programCodes.some(code => !programs.some(p => p.code === code))) throw new ValidationError('Программа не опубликована')
    const data = { result, duties, programCodes, updatedBy: actor }
    await prisma.functionProfile.upsert({ where: { functionId }, create: { functionId, ...data }, update: data })
    return
  }
  if (input.action === 'cancel') {
    const res = await prisma.functionCover.updateMany({
      where: { id: required(input.coverId), cancelledAt: null, endsOn: { gte: workDay(new Date()) } },
      data: { cancelledAt: new Date(), cancelledBy: actor },
    })
    if (!res.count) throw new NotFoundError('Действующее замещение не найдено')
    return
  }
  if (input.action !== 'cover') throw new ValidationError('Неизвестная операция')
  const assignmentId = required(input.assignmentId)
  const substituteId = required(input.substituteId)
  const { startsOn, endsOn } = parsePeriod(input.startsOn, input.endsOn)
  await prisma.$transaction(async tx => {
    // Serialize intersection checks for the same assignment, including concurrent requests.
    await tx.$queryRaw`SELECT id FROM "FunctionAssignment" WHERE id = ${assignmentId} FOR UPDATE`
    const assignment = await tx.functionAssignment.findFirst({
      where: { id: assignmentId, OrgFunction: activeFunction, User: activeUser },
    })
    if (!assignment) throw new NotFoundError('Назначение не найдено')
    if (assignment.userId === substituteId) throw new ValidationError('Выберите другого сотрудника')
    if (!await tx.user.findFirst({ where: { id: substituteId, ...activeUser } })) {
      throw new NotFoundError('Сотрудник недоступен')
    }
    if (await tx.functionCover.findFirst({ where: {
      assignmentId, cancelledAt: null, startsOn: { lte: endsOn }, endsOn: { gte: startsOn },
    } })) throw new ConflictError('На эти даты уже назначен заместитель')
    await tx.functionCover.create({ data: { assignmentId, substituteId, startsOn, endsOn, createdBy: actor } })
  }, { isolationLevel: 'ReadCommitted' })
}
