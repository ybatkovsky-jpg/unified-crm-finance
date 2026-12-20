import {prisma} from '../src/lib/db/prisma'
import {tick} from '../src/lib/db/org-graph-tick'
tick().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect())
