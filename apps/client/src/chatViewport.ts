export interface ChatViewport {bottom:boolean;id?:string;offset:number}
const positions=new WeakMap<object,Map<string,ChatViewport>>();
export const savedViewport=(session:object,room:string)=>positions.get(session)?.get(room);
export function rememberViewport(session:object,room:string,element:HTMLDivElement,bottom:boolean){
  let rooms=positions.get(session);if(!rooms){rooms=new Map();positions.set(session,rooms);}
  const top=element.getBoundingClientRect().top;
  const anchor=[...element.querySelectorAll<HTMLElement>('.message-slot[data-event-id]')].find(row=>row.getBoundingClientRect().bottom>top+1);
  rooms.set(room,{bottom,id:anchor?.dataset.eventId,offset:anchor?anchor.getBoundingClientRect().top-top:0});
}
