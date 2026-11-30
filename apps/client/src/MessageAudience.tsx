import {useEffect,useMemo,useState} from 'react';
import {api} from './api';
import {useStore} from './store';
import {mergeEvents} from './timeline';
import {readersFor,reactionPeople} from './readPositions';
import {Avatar,Modal} from './ui';
import {userTitle} from './contacts';
import type {Message,MatrixEvent,SenderProfile} from './models';
export function MessageAudience({roomId,message,emoji,mode,close,profile}:{roomId:string;message:Message;emoji?:string;mode:'read'|'reactions';close:()=>void;profile:(id:string)=>void}){
  const session=useStore(s=>s.session),events=useStore(s=>s.events[roomId])??[],positions=useStore(s=>s.readPositions[roomId])??{},profiles=useStore(s=>s.profiles[roomId]),names=useStore(s=>s.contactNames);
  const [next,setNext]=useState<string|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState('');
  async function load(from:string|null=null){setLoading(true);setError('');try{if(mode==='read')await useStore.getState().refreshReads(roomId);else{const page=await api.op<{events:MatrixEvent[];profiles:SenderProfile[];next:string|null}>('reactionPage',{roomId,eventId:message.id,from});if(useStore.getState().session!==session)return;if(page&&Array.isArray(page.events)){useStore.setState(s=>({events:{...s.events,[roomId]:mergeEvents(s.events[roomId]??[],page.events)},profiles:{...s.profiles,[roomId]:{...s.profiles[roomId],...Object.fromEntries((page.profiles??[]).map(p=>[p.userId,p]))}}}));setNext(page.next);}}}catch(e){if(useStore.getState().session===session)setError(String(e));}finally{setLoading(false);}}
  useEffect(()=>{void load();},[roomId,message.id,mode,session]);
  const people=useMemo(()=>mode==='read'?readersFor(message,positions).filter(id=>id!==message.sender).map(userId=>({userId,emoji:''})):reactionPeople(message.id,events,emoji),[mode,message,positions,events,emoji]);
  return <Modal title={mode==='read'?'Кто прочитал':'Реакции на сообщение'} close={close}><div className="audience-list">{people.map(person=><button key={person.userId+'|'+person.emoji} className="audience-person" onClick={()=>profile(person.userId)}><Avatar name={profiles?.[person.userId]?.name??person.userId} url={profiles?.[person.userId]?.avatarUrl} size="small"/><span>{userTitle(person.userId,profiles?.[person.userId]?.name??person.userId,names)}<small>{person.userId}</small></span><b>{person.emoji}</b></button>)}</div>{loading&&<p role="status" className="muted">Загружаем…</p>}{!loading&&!people.length&&<p className="muted">{mode==='read'?'Публичных отметок прочтения пока нет':'Реакций пока нет'}</p>}{error&&<p role="alert" className="form-error">{error}</p>}{next&&<button className="text-button" disabled={loading} onClick={()=>void load(next)}>Загрузить ещё реакции</button>}{error&&<button className="text-button" onClick={()=>void load(next)}>Повторить</button>}</Modal>;
}
