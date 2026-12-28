// Quantities are integer micros, never floating point stock quantities.
export type ReadinessMovement = {bomItemId:string; productionId:string|null; micros:number}
export type ReadinessLine = {id:string; required:number}
function checked(n:number):number {
 if(!Number.isSafeInteger(n)||n<0)throw new RangeError('Invalid readiness micros')
 return n
}
function sum(rows:readonly ReadinessMovement[]):number {
 return rows.reduce((total,row)=>checked(total+checked(row.micros)),0)
}
export function calculateProductionReadiness(lines:readonly ReadinessLine[],issues:readonly ReadinessMovement[],reserves:readonly ReadinessMovement[],productionId:string){
 if(!productionId)throw new RangeError('Production identity required')
 if(new Set(lines.map(l=>l.id)).size!==lines.length)throw new RangeError('Duplicate BOM line')
 return lines.map(line=>{
  const required=checked(line.required)
  const out=issues.filter(r=>r.bomItemId===line.id)
  const remaining=reserves.filter(r=>r.bomItemId===line.id)
  const writtenOff=sum(out),reserved=sum(remaining)
  const covered=checked(writtenOff+reserved)
  const ownWrittenOff=sum(out.filter(r=>r.productionId===productionId))
  const ownReserved=sum(remaining.filter(r=>r.productionId===productionId))
  return {bomItemId:line.id,project:{required,writtenOff,reserved,deficit:Math.max(0,required-covered),excess:Math.max(0,covered-required),percent:required===0?null:Math.min(100,covered/required*100)},production:{writtenOff:ownWrittenOff,ownReserved,covered:checked(ownWrittenOff+ownReserved),required:null,deficit:null,percent:null}}
 })
}
