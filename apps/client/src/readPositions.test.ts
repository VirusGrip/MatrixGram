import {it,expect} from 'vitest';
import {mergePositions,readersFor,reactionPeople} from './readPositions';
import type {MatrixEvent,Message} from './models';
const message:Message={id:'$mine',ts:10,sender:'@me:t',body:'Текст',edited:false,deleted:false,encrypted:false,reactions:[]};
it('preserves confirmed reading while a receipt moves outside history, then resolves it without regression or thread leakage',()=>{
  let positions=mergePositions({},[{userId:'@bob:t',eventId:'$mine',eventTs:10}],[]);
  positions=mergePositions(positions,[{userId:'@bob:t',eventId:'$unknown'}],[]);expect(readersFor(message,positions)).toContain('@bob:t');
  positions=mergePositions(positions,Object.values(positions),[{event_id:'$unknown',origin_server_ts:30,type:'m.room.message',sender:'@x:t',content:{}}]);expect(readersFor({...message,id:'$new',ts:20},positions)).toContain('@bob:t');
  positions=mergePositions(positions,[{userId:'@bob:t',eventId:'$old',eventTs:5}],[]);expect(readersFor(message,positions)).toContain('@bob:t');
  const main=mergePositions({},[{userId:'@a:t',eventId:'$last',eventTs:30,thread:'main'}],[]);expect(readersFor({...message,threadId:'$thread'},main)).toEqual([]);expect(readersFor(message,main)).toEqual(['@a:t']);
});
it('lists each reactor once per emoji and removes redacted reactions',()=>{
  const reaction=(id:string,user:string):MatrixEvent=>({event_id:id,sender:user,type:'m.reaction',origin_server_ts:20,content:{'m.relates_to':{rel_type:'m.annotation',event_id:'$mine',key:'❤️'}}});
  const events=[reaction('$1','@bob:t'),reaction('$2','@bob:t'),reaction('$3','@carol:t')];expect(reactionPeople('$mine',events,'❤️')).toHaveLength(2);
  events.push({event_id:'$redact',sender:'@me:t',type:'m.room.redaction',origin_server_ts:30,content:{},redacts:'$3'});expect(reactionPeople('$mine',events)).toEqual([{userId:'@bob:t',emoji:'❤️'}]);
});
