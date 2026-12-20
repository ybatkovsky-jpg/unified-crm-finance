import {randomUUID} from 'node:crypto'
import {it,expect} from 'vitest'
import {prisma} from '@/lib/db/prisma'
import {createWeek,actWeek,loadMinutes} from '@/lib/db/org-week-plans'
import {acknowledgeRetirement} from '@/lib/db/learning'
it.runIf(process.env.ORG_CONTROL_TEST_DB==='1')('mixed week preserves LMS identity and client deadline',async()=>{
 const [owner,head,dept,fn,measurement,tool,learning]=Array.from({length:7},()=>randomUUID())
 await prisma.user.createMany({data:[owner,head].map(id=>({id,name:id,email:id+'@example.invalid',passwordHash:'disabled',updatedAt:new Date()}))})
 await prisma.department.create({data:{id:dept,name:dept,updatedAt:new Date()}})
 await prisma.orgFunction.create({data:{id:fn,departmentId:dept,name:fn,updatedAt:new Date()}})
 await prisma.functionAssignment.createMany({data:[{id:randomUUID(),functionId:fn,userId:owner,role:'responsible'},{id:randomUUID(),functionId:fn,userId:head,role:'head'}]})
 const due=new Date('2030-01-07T10:00:00Z')
 await prisma.task.createMany({data:[{id:measurement,type:'measurement',orgFunctionId:fn},{id:tool,type:'org',orgFunctionId:fn},{id:learning,type:'general',orgFunctionId:null}].map(t=>({...t,title:t.id,assigneeId:owner,createdBy:head,dueDate:due,updatedAt:new Date()}))})
 const program=await prisma.learningProgram.create({data:{code:randomUUID(),version:1,title:'Test',roleCodes:['installer'],materials:[],questions:[],passPercent:80,maxAttempts:3,cooldownMin:0,dueDays:7,publishedAt:new Date(),createdBy:head}})
 const assignment=await prisma.learningAssignment.create({data:{userId:owner,programId:program.id,taskId:learning,dueAt:due}})
 const attempt=await prisma.learningAttempt.create({data:{assignmentId:assignment.id,number:1,questionIds:[],answers:{},score:60,passed:false,submittedAt:new Date()}})
 try{
 const plan=await createWeek(owner,'2030-01-07')
 for(const taskId of [measurement,tool,learning,learning])await actWeek(owner,plan.id,{action:'add',taskId,functionId:fn,scheduledAt:'2030-01-07T12:00:00Z',plannedMinutes:60})
 const submitted=await actWeek(owner,plan.id,{action:'submit'})
 expect(submitted.items).toHaveLength(3)
 expect(loadMinutes(submitted.items).planned).toBe(180)
 const approved=await actWeek(head,plan.id,{action:'approve',reviewId:submitted.reviews[0].id})
 expect(approved.status).toBe('approved')
 expect((await prisma.task.findUniqueOrThrow({where:{id:measurement}})).dueDate).toEqual(due)
 expect((await createWeek(owner,'2030-01-07')).items).toHaveLength(3)
 expect(await prisma.learningAssignment.count({where:{userId:owner,programId:program.id}})).toBe(1)
 await prisma.learningProgram.update({where:{id:program.id},data:{retiredAt:new Date(),retiredReason:'Test retirement'}})
 await expect(acknowledgeRetirement(assignment.id,head)).rejects.toThrow()
 await acknowledgeRetirement(assignment.id,owner)
 const first=await prisma.learningAssignment.findUniqueOrThrow({where:{id:assignment.id}})
 await acknowledgeRetirement(assignment.id,owner)
 expect((await prisma.learningAssignment.findUniqueOrThrow({where:{id:assignment.id}})).retirementAcknowledgedAt).toEqual(first.retirementAcknowledgedAt)
 expect(await prisma.learningAttempt.findUniqueOrThrow({where:{id:attempt.id}})).toEqual(attempt)
 const next=await createWeek(owner,'2030-01-14')
 await expect(actWeek(owner,next.id,{action:'add',taskId:learning,functionId:fn,scheduledAt:'2030-01-14T12:00:00Z',plannedMinutes:60})).rejects.toThrow()
 }finally{await prisma.user.updateMany({where:{id:{in:[owner,head]}},data:{isActive:false}})}
},60000)
