import {describe,it,expect,vi} from 'vitest'
import type {Prisma} from '@prisma/client'
import {productionContext} from '@/lib/db/production-history'
import {ProductionRepository} from '@/lib/db/production'

describe('03C.2 production history',()=>{
  it('has a query-only legacy repository',()=>{
    const names=Object.getOwnPropertyNames(ProductionRepository.prototype).sort()
    expect(names).toEqual(['constructor','count','countStages','findByProject','findByStatus',
      'findMany','findStage','findStagesByStatus','findStages','findUnique'].sort())
  })
  it('refuses writes without an actor',async()=>{
    const query=vi.fn()
    await expect(productionContext({$queryRaw:query} as unknown as Prisma.TransactionClient,'  ','update'))
      .rejects.toMatchObject({statusCode:400})
    expect(query).not.toHaveBeenCalled()
  })
  it('binds transaction-local attributes as values',async()=>{
    const query=vi.fn()
    await productionContext({$queryRaw:query} as unknown as Prisma.TransactionClient,'owner','stage-add')
    expect(query).toHaveBeenCalledTimes(1)
    const [parts,...params]=query.mock.calls[0]
    expect(parts.join('?').match(/,true\)/g)).toHaveLength(2)
    expect(params).toEqual(['owner','stage-add'])
  })
})
