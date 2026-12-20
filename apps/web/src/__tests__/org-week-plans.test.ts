import {it,expect} from 'vitest'
import {weekDate,loadMinutes} from '@/lib/db/org-week-plans'
it('accepts Monday UTC',()=>expect(weekDate('2030-01-07').toISOString()).toBe('2030-01-07T00:00:00.000Z'))
it.each(['2030-01-08','2030-02-31','invalid',null,42])('rejects invalid week %s',v=>expect(()=>weekDate(v)).toThrow())
it('sums planned and actual independently',()=>expect(loadMinutes([{plannedMinutes:60,actualMinutes:30},{plannedMinutes:90,actualMinutes:null}])).toEqual({planned:150,actual:30}))
