import { describe, expect, it } from 'vitest'
import type { FunctionData } from '@/lib/api/org'
import { movePreview } from '@/lib/org/move-preview'
import { chartBranches, chartPage, missingRoles } from '@/lib/org/chart'

const departments = [
  { id: 'a', name: 'Производство', description: null },
  { id: 'b', name: 'Продажи', description: null },
]
const fn: FunctionData = {
  id: '1', name: 'Сборка', departmentId: 'a', description: null,
  FunctionAssignment: [{
    role: 'head', functionId: '1', userId: 'u', id: 'h',
    User: { id: 'u', name: 'Ёлкин', email: 'test@example.org' },
  }],
}

describe('Отделы с подотделами', () => {
  const rows = [
    { ...departments[1], id: 'child', parentId: 'b', name: 'Маркетинг' },
    ...departments,
    { ...departments[1], id: 'leaf', parentId: 'child', name: 'Сайт' },
    { ...departments[1], id: 'third', name: 'Логистика' },
  ]
  const matches = chartBranches(rows, [], '', false)
  const ids = (page: ReturnType<typeof chartPage>) => page.visible.map((m) => m.department.id)

  it('показывает все функции и назначения при переносе подотделов', () => {
    const parent={...fn,departmentId:'child'}
    const child={...fn,id:'2',departmentId:'leaf'}
    const impact=movePreview(rows,[parent,child],'department','child','a')!
    expect(impact).toMatchObject({from:'Продажи',to:'Производство',assignments:2,employees:1})
    expect(impact.departments.map(d=>d.name)).toEqual(['Сайт'])
    expect(impact.functions.map(f=>f.id)).toEqual(['1','2'])
    expect(movePreview(rows,[parent,child],'department','child','b')).toBeUndefined()
    expect(movePreview(rows,[parent,child],'department','leaf',null)).toMatchObject({
      from:'Продажи → Маркетинг',to:'Напрямую в компании',employees:1
    })
  })

  it('показывает полный путь подчинения при смене отдела и родительской функции',()=>{
    const child={...fn,id:'2',name:'Выезд',parentId:fn.id}
    const target={...fn,id:'3',name:'Сервис',departmentId:'leaf'}
    const impact=movePreview(rows,[fn,child,target],'function',fn.id,target.id,'leaf')!
    expect(impact).toMatchObject({from:'Производство',to:'Продажи → Маркетинг → Сайт → Сервис',assignments:2})
    expect(impact.functions.map(f=>f.id)).toEqual(['1','2'])
    expect(movePreview(rows,[fn,child],'function','2',null)).toMatchObject({from:'Производство → Сборка',to:'Производство'})
  })

  it('показывает ветку целиком на странице родителя при изменении ширины', () => {
    const focused = chartPage(matches, 1, 0, false, [], 'leaf')
    expect(focused).toMatchObject({ current: 1, last: 2, count: 3 })
    expect(ids(focused)).toEqual(['b', 'child', 'leaf'])
    expect(ids(chartPage(matches, 2, 1, false, [], 'leaf'))).toEqual(['a', 'b', 'child', 'leaf'])
    expect(ids(chartPage(matches, 2, 1, false, []))).toEqual(['third'])
  })

  it('при сворачивании скрывает всё поддерево, сохраняя соседей', () => {
    expect(ids(chartPage(matches, 1, 1, false, ['b']))).toEqual(['b'])
    expect(ids(chartPage(matches, 1, 1, true, ['child']))).toEqual(['a', 'b', 'child', 'third'])
    expect(ids(chartPage(matches, 1, 1, true, []))).toEqual(['a', 'b', 'child', 'leaf', 'third'])
  })

  it('по конечному продукту находит функцию с цепочкой подразделений и функций', () => {
    const parent = { ...fn, departmentId: 'leaf' }
    const child = { ...parent, id: '2', parentId: parent.id, profile: { result: 'Утверждён каталог' } }
    const found = chartBranches(rows, [child, parent], 'утвержден', false)
    expect(found.map((m) => m.department.id)).toEqual(['b', 'child', 'leaf'])
    expect(found[2].functions.map((f) => f.id)).toEqual(['1', '2'])
  })
})

describe('Поиск по структуре', () => {
  it.each([' елКИН ', 'test@', 'СБОР', 'производ'])('находит сотрудника, отдел и функцию по %s', term => {
    expect(chartBranches(departments, [fn], term, false)).toEqual([{ department: departments[0], functions: [fn] }])
  })
  it('показывает пустые отделы отдельно от вакансий', () => {
    expect(chartBranches(departments, [fn], '', false)).toHaveLength(2)
    expect(chartBranches(departments, [fn], '', true)).toHaveLength(1)
    expect(missingRoles(fn)).toEqual(['responsible'])
    expect(missingRoles({ ...fn, FunctionAssignment: [] })).toEqual(['head', 'responsible'])
  })
})
