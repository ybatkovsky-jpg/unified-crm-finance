export function parseTrigger(raw:unknown){
 if(!raw||typeof raw!=='object'||Array.isArray(raw))throw Error('Некорректное правило')
 const b=raw as Record<string,unknown>
 const id=(v:unknown)=>{if(typeof v!=='string'||!v.trim()||v.length>200)throw Error('Выберите значение');return v.trim()}
 if(typeof b.enabled!=='boolean')throw Error('Укажите состояние правила')
 const common={versionId:id(b.versionId),actorId:id(b.actorId),enabled:b.enabled}
 if(b.kind==='stage'){
  if(b.nextAt!=null||b.intervalMinutes!=null)throw Error('Несовместимые параметры расписания')
  return {...common,stageId:id(b.stageId),nextAt:null,intervalMinutes:null}
 }
 if(b.kind!=='schedule'||b.stageId!=null)throw Error('Некорректный тип правила')
 if(typeof b.intervalMinutes!=='number'||!Number.isInteger(b.intervalMinutes)||b.intervalMinutes<1||b.intervalMinutes>525600)throw Error('Интервал от 1 до 525600 минут')
 if(typeof b.nextAt!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(b.nextAt))throw Error('Укажите дату UTC')
 const nextAt=new Date(b.nextAt)
 if(!Number.isFinite(+nextAt)||nextAt.toISOString().replace('.000Z','Z')!==b.nextAt.replace('.000Z','Z'))throw Error('Некорректная дата')
 return {...common,stageId:null,nextAt,intervalMinutes:b.intervalMinutes}
}
