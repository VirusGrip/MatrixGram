import {test,expect,type Page} from '@playwright/test';
import {fixtureApi,login} from './fixtures';
const adapter=fixtureApi+`
events=Array.from({length:80},(_,i)=>({event_id:'$m'+i,sender:i%2?session.userId:'@bob:test',type:'m.room.message',origin_server_ts:1000+i,content:{msgtype:'m.text',body:'Сообщение '+i}}));
let readPosition={userId:'@bob:test',eventId:'$m79',eventTs:1079};
const originalOp=api.op;api.op=async(kind,args={})=>kind==='readState'?{positions:[readPosition],profiles}:originalOp(kind,args);
window.__more=()=>{events=[...events,...Array.from({length:30},(_,i)=>({event_id:'$new'+i,sender:session.userId,type:'m.room.message',origin_server_ts:2000+i,content:{msgtype:'m.text',body:'Новое сообщение '+i}}))];publish('!plain:test')};
window.__receipt=()=>{readPosition={userId:'@bob:test',eventId:'$outside',eventTs:3000};const original=api.op;api.op=async(kind,args)=>{if(kind==='readState')await new Promise(resolve=>window.__finishRead=resolve);return original(kind,args)};updates.forEach(update=>update(session.userId+'|'+session.deviceId,{rooms,timelines:[],connection:'online',ephemeral:[{roomId:'!plain:test',type:'m.receipt',content:{'$outside':{'m.read':{'@bob:test':{ts:999999}}}}}]}));};
`;
async function anchor(page:Page){return page.locator('.timeline').evaluate(el=>{const top=el.getBoundingClientRect().top;const row=[...el.querySelectorAll<HTMLElement>('[data-event-id]')].find(e=>e.getBoundingClientRect().bottom>top+1)!;return {id:row.dataset.eventId!,offset:row.getBoundingClientRect().top-top};});}
test('new messages stay visible after layout changes and reopening; browsing anchor and read checks survive late receipts',async({page})=>{
  await login(page,adapter);await page.getByRole('button',{name:'Открыть Команда Matrix'}).click();await expect(page.locator('[data-event-id="$m79"] [aria-label="Прочитано"]')).toBeVisible();
  await page.getByRole('textbox',{name:'Сообщение',exact:true}).fill('Большой черновик\n'.repeat(7));await page.evaluate(()=>(window as any).__more());await expect(page.locator('[data-event-id="$new29"]')).toBeInViewport();
  await page.getByRole('button',{name:'Открыть Закрытая комната'}).click();await page.getByRole('button',{name:'Открыть Команда Matrix'}).click();await expect(page.locator('[data-event-id="$new29"]')).toBeInViewport();
  const viewport=await page.locator('.timeline').boundingBox();await page.mouse.move(viewport!.x+100,viewport!.y+200);await page.mouse.wheel(0,-750);await expect.poll(async()=>(await anchor(page)).id).not.toBe('$new29');const before=await anchor(page);
  await page.getByRole('button',{name:'Открыть Закрытая комната'}).click();await page.getByRole('button',{name:'Открыть Команда Matrix'}).click();await expect.poll(async()=>(await anchor(page)).id).toBe(before.id);await expect.poll(async()=>Math.abs((await anchor(page)).offset-before.offset)).toBeLessThan(3);
  await page.evaluate(()=>(window as any).__receipt());await expect(page.locator('[data-event-id="$m79"] [aria-label="Прочитано"]')).toBeVisible();await expect.poll(()=>page.evaluate(()=>typeof (window as any).__finishRead)).toBe('function');await page.evaluate(()=>(window as any).__finishRead());
  await page.getByRole('button',{name:'Открыть Закрытая комната'}).click();await page.getByRole('button',{name:'Открыть Команда Matrix'}).click();await expect(page.locator('[data-event-id="$m79"] [aria-label="Прочитано"]')).toBeVisible();
  const down = page.getByRole('button',{name:'К последним сообщениям'});
  await expect(down).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>(window as any).__notificationContext.reading)).toBeNull();
  await down.click();
  await expect(page.locator('[data-event-id="$new29"]')).toBeInViewport();
  await expect(down).toBeHidden();
  await expect.poll(()=>page.evaluate(()=>(window as any).__notificationContext.reading)).toBe('!plain:test');
});
test('reader list uses later receipts and reaction list loads names and more pages',async({page})=>{
  await login(page,fixtureApi+`
    events=[{event_id:'$mine',sender:session.userId,type:'m.room.message',origin_server_ts:1000,content:{msgtype:'m.text',body:'Моё сообщение'}},{event_id:'$react',sender:'@bob:test',type:'m.reaction',origin_server_ts:2000,content:{'m.relates_to':{rel_type:'m.annotation',event_id:'$mine',key:'❤️'}}}];
    const original=api.op;api.op=async(kind,args={})=>kind==='readState'?{positions:[{userId:'@bob:test',eventId:'$later',eventTs:3000}],profiles}:kind==='reactionPage'?{events:args.from?[{event_id:'$carol',sender:'@carol:test',type:'m.reaction',origin_server_ts:2001,content:{'m.relates_to':{rel_type:'m.annotation',event_id:'$mine',key:'❤️'}}}]:[events[1]],profiles:[...profiles,{userId:'@carol:test',name:'Каролина'}],next:args.from?null:'page2'}:original(kind,args);
  `);await page.getByRole('button',{name:'Открыть Команда Matrix'}).click();await page.getByRole('button',{name:'Кто прочитал сообщение',exact:true}).click();const readers=page.getByRole('dialog',{name:'Кто прочитал',exact:true});await expect(readers).toContainText('Bob');await readers.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.getByRole('button',{name:'Кто поставил ❤️',exact:true}).click();const reactions=page.getByRole('dialog',{name:'Реакции на сообщение',exact:true});await expect(reactions).toContainText('Bob');await reactions.getByRole('button',{name:'Загрузить ещё реакции'}).click();await expect(reactions).toContainText('Каролина');await expect(reactions.locator('.audience-person')).toHaveCount(2);
});
