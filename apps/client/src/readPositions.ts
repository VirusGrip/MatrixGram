import type {MatrixEvent,Message} from './models';
export interface ReadPosition {userId:string;eventId:string;eventTs?:number|null;thread?:string|null}
export function mergePositions(old:Record<string,ReadPosition>,positions:ReadPosition[],events:MatrixEvent[]){
  const times=new Map(events.map(e=>[e.event_id,e.origin_server_ts]));const result={...old};
  for(const position of positions){if(!position||typeof position.userId!=='string'||typeof position.eventId!=='string'||position.thread&&position.thread!=='main')continue;
    const key=position.userId+'|'+(position.thread??''),previous=result[key],ts=position.eventTs??times.get(position.eventId);
    if(previous?.eventTs!=null&&ts==null){result[key+'|pending']={...position,eventTs:null};continue;}
    if(previous?.eventTs!=null&&ts!=null&&ts<previous.eventTs)continue;
    result[key]={...position,eventTs:ts};
    if(result[key+'|pending']?.eventId===position.eventId)delete result[key+'|pending'];
  }return result;
}
export function readersFor(message:Message,positions:Record<string,ReadPosition>){return [...new Set(Object.values(positions).filter(p=>(!p.thread||!message.threadId)&&(p.eventId===message.id||p.eventTs!=null&&p.eventTs>=message.ts)).map(p=>p.userId))];}
export function reactionPeople(id:string,events:MatrixEvent[],key?:string){
  const removed=new Set(events.filter(e=>e.unsigned?.redacted_because).map(e=>e.event_id));
  for(const e of events)if(e.type==='m.room.redaction')removed.add(e.redacts??String(e.content.redacts??''));
  const people=new Map<string,{userId:string;emoji:string}>();
  for(const e of events){const rel=e.content['m.relates_to'] as Record<string,unknown>|undefined;if(e.type==='m.reaction'&&!removed.has(e.event_id)&&rel?.rel_type==='m.annotation'&&rel.event_id===id&&typeof rel.key==='string'&&(!key||rel.key===key))people.set(e.sender+'|'+rel.key,{userId:e.sender,emoji:rel.key});}
  return [...people.values()];
}
