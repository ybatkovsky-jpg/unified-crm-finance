import {describe,it,expect} from 'vitest'
import {percent,isWon,nextSuccessStage,firstStage,type StageIdentity} from '@/lib/analytics/conversion'
const stage=(id:string,order:number,pipelineId='a',isWonStage=false,isLostStage=false):StageIdentity=>({id,order,pipelineId,isWonStage,isLostStage})
describe('E07-01 snapshot conversion',()=>{
 it('distinguishes conversion from win rate and guards zero denominators',()=>{
  expect(percent(2,10)).toBe(20);expect(percent(2,5)).toBe(40)
  expect(percent(0,0)).toBe(0);expect(percent(2,0)).toBe(0)
 })
 it('counts wins by flag and never counts loss, even a contradictory flag',()=>{
  expect([stage('won',2,'a',true),stage('lost',3,'a',false,true),stage('both',4,'a',true,true),stage('won2',1,'a',true)].filter(isWon).map(s=>s.id)).toEqual(['won','won2'])
 })
 it('skips loss and unrelated pipelines; terminal stages have no successor',()=>{
  const first=stage('first',0),lost=stage('lost',1,'a',false,true),won=stage('won',3,'a',true),foreign=stage('foreign',2,'b')
  const rows=[won,foreign,lost,first]
  expect(nextSuccessStage(first,rows)).toBe(won)
  expect(nextSuccessStage(won,rows)).toBeUndefined()
  expect(nextSuccessStage(lost,rows)).toBeUndefined()
  expect(nextSuccessStage(foreign,rows)).toBeUndefined()
  expect(firstStage(won,rows)).toBe(first)
  expect(firstStage(foreign,rows)).toBe(foreign)
 })
 it('handles a pipeline without won, and empty stages',()=>{
  const first=stage('first',0),last=stage('last',2)
  expect(nextSuccessStage(first,[last,first])).toBe(last)
  expect(nextSuccessStage(last,[last,first])).toBeUndefined()
  expect(firstStage(first,[])).toBeUndefined()
  expect([first,last].filter(isWon)).toHaveLength(0)
 })
})
