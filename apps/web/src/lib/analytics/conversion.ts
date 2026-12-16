// Snapshot metrics, not historical transition/cohort rates.
export function percent(numerator:number,denominator:number):number{
 return denominator>0?Math.round(numerator/denominator*100):0
}
export type StageIdentity={id:string;pipelineId:string;order:number;isWonStage:boolean;isLostStage:boolean}
export function isWon(stage:StageIdentity):boolean{return stage.isWonStage&&!stage.isLostStage}
export function nextSuccessStage<T extends StageIdentity>(stage:T,stages:readonly T[]):T|undefined{
 if(stage.isWonStage||stage.isLostStage)return undefined
 return stages.filter(s=>s.pipelineId===stage.pipelineId&&!s.isLostStage&&s.order>stage.order)
  .sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id))[0]
}
export function firstStage<T extends StageIdentity>(stage:T,stages:readonly T[]):T|undefined{
 return stages.filter(s=>s.pipelineId===stage.pipelineId)
  .sort((a,b)=>a.order-b.order||a.id.localeCompare(b.id))[0]
}
