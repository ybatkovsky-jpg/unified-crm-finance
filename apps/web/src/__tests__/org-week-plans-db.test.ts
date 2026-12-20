import {randomUUID} from 'node:crypto'
import {it,expect} from 'vitest'
import {prisma} from '@/lib/db/prisma'
import {createWeek,actWeek,loadMinutes} from '@/lib/db/org-week-plans'
it.runIf(process.env.ORG_CONTROL_TEST_DB==='1')('weekly plans, function approvals, carryover and unique task allocation',async()=>{
 const [owner,head,head2,outsider,department,f1,f2,t1,t2]=Array.from({length:9},()=>randomUUID())
 const users=[owner,head,head2,outsider]
 await prisma.user.createMany({data:users.map(id=>({id,name:id,email:id+'@example.invalid',passwordHash:'disabled',updatedAt:new Date()}))})
 await prisma.department.create({data:{id:department,name:department,updatedAt:new Date()}})
 await prisma.orgFunction.createMany({data:[f1,f2].map(id=>({id,departmentId:department,name:id,updatedAt:new Date()}))})
 const due=new Date('2030-01-07T10:00:00Z')
 await prisma.task.createMany({data:[{id:t1,type:'measurement',orgFunctionId:f1},{id:t2,type:'org',orgFunctionId:f2}].map(t=>({...t,title:t.id,assigneeId:owner,createdBy:owner,dueDate:due,updatedAt:new Date()}))})
 try{
 const p=await createWeek(owner,'2030-01-07')
 expect((await createWeek(owner,'2030-01-07')).id).toBe(p.id)
 const add=(taskId:string)=>({action:'add',taskId,scheduledAt:'2030-01-07T12:00:00Z',plannedMinutes:60})
 await expect(actWeek(outsider,p.id,add(t1))).rejects.toThrow()
 await actWeek(owner,p.id,add(t1))
 await actWeek(owner,p.id,add(t1))
 const both=await actWeek(owner,p.id,add(t2))
 expect(both.items).toHaveLength(2)
 expect(loadMinutes(both.items).planned).toBe(120)
 await expect(actWeek(owner,p.id,{action:'submit'})).rejects.toThrow()
 await prisma.functionAssignment.createMany({data:[{functionId:f1,userId:owner,role:'responsible'},{functionId:f2,userId:owner,role:'responsible'},{functionId:f1,userId:head,role:'head'},{functionId:f2,userId:head2,role:'head'}].map(a=>({...a,id:randomUUID()}))})
 const review=await actWeek(owner,p.id,{action:'submit'})
 const r1=review.reviews.find(r=>r.functionId===f1)!,r2=review.reviews.find(r=>r.functionId===f2)!
 await expect(actWeek(head,p.id,{action:'approve',reviewId:r2.id})).rejects.toThrow()
 expect((await actWeek(head,p.id,{action:'approve',reviewId:r1.id})).status).toBe('review')
 await expect(actWeek(head2,p.id,{action:'return',reviewId:r2.id,comment:''})).rejects.toThrow()
 expect((await actWeek(head2,p.id,{action:'return',reviewId:r2.id,comment:'Исправить'})).status).toBe('returned')
 const again=await actWeek(owner,p.id,{action:'submit'})
 for(const r of again.reviews)await actWeek(r.reviewerId,p.id,{action:'approve',reviewId:r.id})
 const actual=await actWeek(owner,p.id,{action:'actual',itemId:both.items[0].id,actualMinutes:45})
 expect(actual.status).toBe('approved')
 expect(loadMinutes(actual.items)).toEqual({planned:120,actual:45})
 const next=await createWeek(owner,'2030-01-14')
 const carried=await actWeek(owner,next.id,{...add(t1),scheduledAt:'2030-01-14T12:00:00Z'})
 expect(carried.items[0].originalDue).toEqual(due)
 expect((await prisma.task.findUniqueOrThrow({where:{id:t1}})).dueDate).toEqual(due)
 }finally{await prisma.user.updateMany({where:{id:{in:users}},data:{isActive:false}})}
},60000)
