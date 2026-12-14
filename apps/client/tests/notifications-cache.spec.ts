import { test,expect } from '@playwright/test';
import { fixtureApi,login } from './fixtures';

test('notification click opens its chat and a cold activation waits for login',async({page})=>{
  const adapter=fixtureApi+`window.__pendingNotification={id:'cold',target:{kind:'room',roomId:'!secret:test',sessionKey:session.userId+'|'+session.deviceId}};`;
  await login(page,adapter);
  await expect(page.locator('.chat-heading h2')).toHaveText('Закрытая комната');
  await expect.poll(()=>page.evaluate(()=>(window as any).__notificationAcknowledged)).toBe('cold');
  await page.evaluate(()=>(window as any).__notificationOpen({id:'warm',target:{kind:'room',roomId:'!plain:test',sessionKey:'@alice:test|TEST'}}));
  await expect(page.locator('.chat-heading h2')).toHaveText('Команда Matrix');
  await expect.poll(()=>page.evaluate(()=>(window as any).__notificationAcknowledged)).toBe('warm');
});
test('notification for another account never opens the current account chat',async({page})=>{
  await login(page);
  await page.evaluate(()=>(window as any).__notificationOpen({id:'other',target:{kind:'room',roomId:'!plain:test',sessionKey:'@other:test|DEVICE'}}));
  await expect(page.locator('.notification-account')).toContainText('@other:test');
  await expect(page.locator('.chat-panel')).toHaveCount(0);
  expect(await page.evaluate(()=>(window as any).__notificationAcknowledged)).toBeUndefined();
});
test('update is announced at startup and opens the shared download panel',async({page})=>{
  const adapter=fixtureApi+`api.checkUpdate=async()=>({currentVersion:'0.5.3',configured:true,platform:'windows',repository:'VirusGrip/MatrixGram',available:{version:'0.5.4',notes:'Обновлён кеш'}});`;
  await login(page,adapter);
  await expect(page.locator('.update-notice')).toContainText('0.5.4');
  await expect.poll(()=>page.evaluate(()=>(window as any).__notifications?.filter((n:any)=>n.title==='Обновление MatrixGram').length)).toBe(1);
  await page.locator('.update-notice').click();
  await expect(page.getByRole('dialog',{name:'Обновление MatrixGram'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Скачать обновление',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Закрыть',exact:true}).click();
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  expect(await page.evaluate(()=>(window as any).__notifications.filter((n:any)=>n.title==='Обновление MatrixGram').length)).toBe(1);
});
test('offline startup displays cached messages and profiles without waiting for history',async({page})=>{
  const adapter=fixtureApi.replaceAll("connection:'online'","connection:'reconnecting'")+`api.history=async()=>{window.__unexpectedHistory=true;throw Error('offline')};`;
  await login(page,adapter);
  await page.getByRole('button',{name:'Открыть Команда Matrix',exact:true}).click();
  await expect(page.locator('.message-text')).toContainText('Привет, команда!');
  await expect(page.locator('.sender')).toHaveText('Bob');
  expect(await page.evaluate(()=>(window as any).__unexpectedHistory)).toBeUndefined();
});
test('slow network cannot block local previews or overwrite a newer room list',async({page})=>{
  await login(page,fixtureApi+`
    encryption.enabled=true;
    const oldRooms=rooms.map(room=>({...room}));
    api.rooms=async()=>new Promise(resolve=>window.__releaseRooms=()=>resolve(oldRooms));
    rooms.push({...rooms[1],id:'!second:test',name:'Вторая'}, {...rooms[1],id:'!third:test',name:'Третья'},
      {...rooms[1],id:'!fresh:test',name:'Свежий чат',lastTs:8000,lastBody:'Уже на диске'});
    const cached=api.cached;
    api.cached=async id=>{if(id==='!fresh:test')window.__unnecessaryRead=true;return id==='!third:test'?
      {roomId:id,events:[{...events[0],origin_server_ts:5000,content:{body:'Из старого кеша'}}],next:null,profiles}:cached(id)};
    api.history=async id=>{window.__fetches=[...(window.__fetches||[]),id];return new Promise(()=>{})};
  `);
  const sidebar = page.locator('.room-list');
  await expect(sidebar).toContainText('Уже на диске');
  await expect(sidebar).toContainText('Из старого кеша');
  await page.evaluate(()=>(window as any).__releaseRooms());
  await expect.poll(()=>page.evaluate(()=>(window as any).__fetches?.length)).toBe(2);
  expect(await page.evaluate(()=>(window as any).__unnecessaryRead)).toBeUndefined();
  await expect(sidebar.locator('.room-select').first()).toContainText('Свежий чат');
});
test.describe('touch message actions',()=>{
  test.use({hasTouch:true,isMobile:true,viewport:{width:412,height:915}});
  test('jump returns to the latest message on a narrow phone', async({page})=>{
    await login(page,fixtureApi+`events=Array.from({length:90},(_,i)=>({...events[0],event_id:'$'+i,origin_server_ts:i,content:{body:'Строка '+i}}));`);
    await page.getByRole('button',{name:'Открыть Команда Matrix'}).tap();
    const latest=page.locator('[data-event-id="$89"]');
    await expect(latest).toBeInViewport();
    await page.locator('.timeline').evaluate(el=>{el.dispatchEvent(new Event('touchstart',{bubbles:true}));el.scrollTop=0;});
    const down=page.getByRole('button',{name:'К последним сообщениям'});
    await expect(down).toBeInViewport();
    await down.tap();
    await expect(latest).toBeInViewport();
    await expect(down).toBeHidden();
  });
  test('thumb action is hidden and reactions are available through the message menu',async({page})=>{
    await login(page);await page.getByRole('button',{name:'Открыть Команда Matrix',exact:true}).click();
    await expect(page.getByRole('button',{name:'Реакция 👍',exact:true})).toBeHidden();
    const bubble=page.locator('.bubble').first();
    await bubble.dispatchEvent('pointerdown',{pointerId:1,pointerType:'touch',isPrimary:true,button:0,clientX:80,clientY:200});
    await expect(page.getByRole('menuitem',{name:'Выделить сообщение',exact:true})).toBeVisible();
    await bubble.dispatchEvent('pointerup',{pointerId:1,pointerType:'touch',isPrimary:true});
    await expect(page.locator('.message-menu')).toBeVisible();
  });
});
