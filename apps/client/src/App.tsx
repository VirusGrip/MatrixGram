import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type MouseEvent as ReactMouseEvent } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { ArrowDown, ArrowLeft, Check, CheckCheck, CircleAlert, CircleCheck, Copy, Folder, Forward, Globe, Info, KeyRound, LockKeyhole, LogOut, Menu, MessageCircle, Mic, Moon, Paperclip, Pencil, Pin, Plus, Reply, Search, Send, ShieldOff, Smile, Sun, Trash2, Users, WifiOff, X } from 'lucide-react';
import { api, nativeAvailable, onConnection, onUpdate } from './api';
import { useStore } from './store';
import { mergeEvents, projectTimeline } from './timeline';
import type { Message, RoomSummary, Profile } from './models';
import { Avatar, Modal } from './ui';
import {ComposerInput} from './ComposerInput';
import {MessageMenu, type MessageMenuTarget} from './MessageMenu';
import { EncryptionDialog, FolderManager, PeopleSearch } from './SidebarFeatures';
import { memberLabel, sameMessageGroup } from './presentation';
import { clearMediaCache, FormattedText, MediaView, VoiceRecorder } from './Media';
import { AccountProfile, DevicesPanel, ForwardDialog, KeyExport, PersonProfile, RoomDirectory, RoomInfo } from './RoomFeatures';
import { DesktopPreferences } from './SettingsExtras';
import { readingVisible, useNotificationContext, useReadingRoom } from './notificationContext';
import { CallService } from './Calls';
import { ChatMenu } from './ChatMenu';
import { useMessagePress } from './useMessagePress';
import {PollView,PollService} from './PollView';
import {EmojiPanel} from './EmojiPanel';
import {PinnedBar} from './PinnedBar';
import {MessageAudience} from './MessageAudience';
import {readersFor} from './readPositions';
import {savedViewport,rememberViewport} from './chatViewport';
import { Accounts } from './Accounts';
import {TransferService,OutgoingFiles,enqueueFiles} from './Transfers';
import {AttachedFiles,attachFiles,takeAttachments,takeSharedText,useAttachments} from './Attachments';
import { useIncomingShare } from './IncomingShare';
import { HistorySearch } from './HistorySearch';
import { RoomList } from './ChatList';
import { RoomPreviews } from './RoomPreviews';
import { Invitations } from './Invitations';
import { presentRoom } from './roomPresentation';
import { userTitle } from './contacts';
import { cachedTimeline, emptyEvents } from './timelineCache';
import { filterRooms } from './roomFilter';
import { registerUpdatePreparation } from './UpdatePreparation';
const timeFormat = new Intl.DateTimeFormat('ru-RU', {hour:'2-digit',minute:'2-digit'});
const time = (ts: number) => timeFormat.format(ts);
const dateFormat = new Intl.DateTimeFormat('ru-RU', {day:'numeric',month:'long'});
const date = (ts: number) => dateFormat.format(ts);

function Login({ loading }: { loading: boolean }) {
  const [server, setServer] = useState('https://matrix.mad-frog.ru');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const error = useStore(s => s.error);
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); useStore.getState().setError(null);
    try {
      const session = await api.login(server, username, password);
      setPassword(''); useStore.getState().setSession(session);
      await useStore.getState().loadInitialRooms(session);
    } catch (error) { useStore.getState().setError(error); }
    finally { setBusy(false); }
  }
  return <main className="login-screen">
    <div className="login-orbit orbit-one"/><div className="login-orbit orbit-two"/>
    <section className="login-card">
      <div className="brand-logo"><Send size={36} strokeWidth={1.6}/></div>
      <span className="eyebrow">ВАШИ ЛЮДИ. ВАШ СЕРВЕР.</span>
      <h1>MatrixGram<span>.</span></h1>
      <p className="login-intro">Привычное общение.<br/>Открытая сеть Matrix.</p>
      {!nativeAvailable() && <div className="notice"><Info size={18}/>Открыта веб-оболочка. Для подключения к Matrix запустите приложение Windows или Android.</div>}
      {loading ? <p role="status" className="loading-text">Восстанавливаем сессию…</p> : <form onSubmit={submit}>
        <label>Сервер<input type="url" value={server} onChange={e => setServer(e.target.value)} required autoComplete="url" spellCheck={false}/></label>
        <label>Логин или Matrix ID<input value={username} onChange={e => setUsername(e.target.value)} placeholder="@вы:matrix.mad-frog.ru" required autoComplete="username" autoCapitalize="none" spellCheck={false}/></label>
        <label>Пароль<input type="password" value={password} onChange={e => setPassword(e.target.value)} required autoComplete="current-password"/></label>
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="primary login-submit" type="submit" disabled={busy || !nativeAvailable()}>{busy ? 'Подключаемся…' : 'Войти в MatrixGram'}<Send size={18}/></button>
      </form>}
      {error && !loading && <button className="text-button" onClick={() => { void api.forget().then(() => useStore.getState().setError(null)).catch(e => useStore.getState().setError(e)); }}>Сбросить сохранённую сессию на этом устройстве</button>}
      <p className="login-note"><KeyRound size={17}/>Зашифрованные комнаты можно открыть после входа.<br/>Восстановление ключей необязательно.</p>
      {!loading && nativeAvailable() && <Accounts savedOnly/>}
    </section>
    <footer>MatrixGram · 0.5.15 · ранняя версия</footer>
  </main>;
}

function CreateRoom({ close }: { close: () => void }) {
  const [name, setName] = useState(''), [invite, setInvite] = useState(''), [isPublic, setPublic] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [channel, setChannel] = useState(false), [encrypted, setEncrypted] = useState(false), [topic, setTopic] = useState('');
  async function submit(event: FormEvent) {
    event.preventDefault(); setBusy(true); setError('');
    try {
      const id = channel || encrypted || topic ? await api.op<string>('createRoom', { name, topic, invite: invite.split(/[\s,]+/).filter(Boolean), public: isPublic, channel, encrypted }) : await api.create(name, invite.split(/[\s,]+/).filter(Boolean), isPublic);
      if (encrypted) useStore.setState({ encryption: await api.encryptionStatus() });
      const rooms = await api.rooms(); useStore.setState({ rooms, activeRoom: id }); close();
    } catch (e) { setError(String(e)); } finally { setBusy(false); }
  }
  return <Modal title="Новая комната" close={close}><form onSubmit={submit} className="modal-form">
    <label>Название<input autoFocus value={name} onChange={e => setName(e.target.value)} required maxLength={255} placeholder="Например, наша команда"/></label>
    <label>Участники< textarea value={invite} onChange={e => setInvite(e.target.value)} placeholder="@имя:matrix.mad-frog.ru — через пробел" rows={3}/></label>
    <label className="checkbox"><input type="checkbox" checked={isPublic} onChange={e => setPublic(e.target.checked)}/>Публичная комната в каталоге сервера</label>
    <label>Описание<textarea value={topic} onChange={e => setTopic(e.target.value)} maxLength={4096}/></label>
    <label className="checkbox"><input type="checkbox" checked={channel} onChange={e => setChannel(e.target.checked)}/>Канал: публикуют только администраторы</label>
    <label className="checkbox"><input type="checkbox" checked={encrypted} onChange={e => setEncrypted(e.target.checked)}/>Сквозное шифрование E2EE</label>
    {!encrypted && <div className="notice"><ShieldOff size={20}/>Комната создаётся без сквозного шифрования. Сервер может читать сообщения.</div>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary" disabled={busy}>{busy ? 'Создаём…' : 'Создать комнату'}</button>
  </form></Modal>;
}

function OwnAvatar({size}: {size:string}) {
  const profile=useStore(s=>s.ownProfile),session=useStore(s=>s.session);
  return <Avatar name={profile?.displayName||session?.userId||''} url={profile?.avatarUrl} size={size}/>;
}

function Preferences({ close, theme, setTheme, openDirectory }: { close: () => void; theme: string; setTheme: (value: string) => void; openDirectory: () => void }) {
  const session = useStore(s => s.session)!;
  const encryptedEnabled = useStore(s => s.encryption.enabled);
  const [confirm, setConfirm] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  return <Modal title="Настройки" close={close}>
    <div className="profile"><OwnAvatar size="large"/><strong>{session.userId}</strong><span>{session.homeserver}</span></div>
    <AccountProfile/>
    <Accounts/>
    <div className="settings-section"><h3>Оформление</h3><div className="segmented"><button className={theme === 'light' ? 'active' : ''} onClick={() => setTheme('light')}><Sun size={17}/>Светлая</button><button className={theme === 'dark' ? 'active' : ''} onClick={() => setTheme('dark')}><Moon size={17}/>Тёмная</button></div></div>
    <div className="settings-section"><h3>Сессия</h3><p className="muted">Устройство: {session.deviceId}</p><p className="muted">{session.persisted ? 'Сессия и ключ хранилища защищены системным хранилищем устройства.' : 'Сессия хранится только до закрытия приложения.'}</p><p className="muted">Ключи E2EE можно подключить кнопкой сбоку.</p></div>
    <DesktopPreferences/>
    <button className="text-button" onClick={openDirectory}><Globe size={16}/>Каталог публичных комнат</button>
    <DevicesPanel/>
    {encryptedEnabled && <KeyExport/>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {confirm ? <div className="confirm-row"><span>Завершить эту сессию на сервере?{encryptedEnabled && ' Ключи, которых нет в резервной копии или экспорте, могут стать недоступны после выхода.'}</span><button className="danger" disabled={busy} onClick={async () => { setBusy(true); try { await api.logout(); useStore.getState().clear(); close(); } catch (e) { setError(String(e)); } finally { setBusy(false); } }}>Выйти</button><button className="text-button" onClick={() => setConfirm(false)}>Отмена</button></div> : <button className="logout-button" onClick={() => setConfirm(true)}><LogOut size={18}/>Выйти из аккаунта</button>}
  </Modal>;
}

function ChatView({ room, toggleInfo, openEncryption }: { room: RoomSummary; showInfo: boolean; toggleInfo: () => void; openEncryption: () => void }) {
  const messagePress = useMessagePress();
  const session = useStore(s => s.session)!;
  const raw = useStore(s => s.events[room.id]);
  const positions=useStore(s=>s.readPositions[room.id]);
  const [audience,setAudience]=useState<{message:Message;mode:'read'|'reactions';emoji?:string}|null>(null);
  const messages = useMemo(() => cachedTimeline(raw ?? emptyEvents), [raw]);
  const allPending = useStore(s => s.pending);
  const pending = allPending.filter(p => p.roomId === room.id);
  const cursor = useStore(s => s.cursors[room.id]);
  const [body, setBody] = useState(''), [loading, setLoading] = useState(false), [sending, setSending] = useState(false);
  const [reply, setReply] = useState<Message | null>(null), [edit, setEdit] = useState<Message | null>(null), [deleting, setDeleting] = useState<Message | null>(null);
  const [find, setFind] = useState(''), [searchOpen, setSearchOpen] = useState(false);
  const [serverSearch, setServerSearch] = useState(false), [highlight, setHighlight] = useState('');
  const focusMessage = useRef<string | null>(null);
  const [forward, setForward] = useState<Message[] | null>(null), [person, setPerson] = useState(''), [recording, setRecording] = useState(false), [emoji, setEmoji] = useState(false), [markdown, setMarkdown] = useState(false), [context, setContext] = useState<(MessageMenuTarget & {message:Message}) | null>(null);
  const contactNames = useStore(s => s.contactNames);
  const [selecting, setSelecting] = useState(false), [selected, setSelected] = useState<Set<string>>(new Set());
  const selectedMessages = useMemo(() => messages.filter(message => selected.has(message.id) && !message.deleted && !message.encrypted), [messages, selected]);
  const eligible = useMemo(() => messages.filter(message => !message.deleted && !message.encrypted), [messages]);
  useEffect(() => { const available = new Set(eligible.map(message => message.id)); setSelected(current => { const remaining = new Set([...current].filter(id => available.has(id))); return remaining.size === current.size ? current : remaining; }); }, [eligible]);
  function clearSelection() { setSelecting(false); setSelected(new Set()); }
  function selectMessage(message: Message) {
    if (message.deleted || message.encrypted) return;
    setSelected(current => { const value = new Set(current); if (value.has(message.id)) value.delete(message.id); else if (value.size < 100) value.add(message.id); return value; });
  }
  useEffect(() => { const escape = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) clearSelection(); }; if (selecting) window.addEventListener('keydown', escape); return () => window.removeEventListener('keydown', escape); }, [selecting]);
  const fileInput = useRef<HTMLInputElement>(null);
  const emojiTrigger=useRef<HTMLButtonElement>(null);
  const files=useAttachments(s=>s.files[room.id])??[];
  const incomingText=useAttachments(s=>s.text[room.id]);
  const profiles = useStore(s => s.profiles[room.id]);
  const ownProfile = useStore(s => s.ownProfile);
  function openMessageMenu(message: Message, event: ReactMouseEvent<HTMLElement>) {
    event.preventDefault();
    const bounds = event.currentTarget.getBoundingClientRect();
    setContext({message,anchor:event.currentTarget,x:event.clientX||bounds.left,y:event.clientY||bounds.bottom});
  }
  function composerFocus() { requestAnimationFrame(()=>document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus()); }

  const canSend = useStore(s => s.canSend[room.id]) ?? true;
  const [inviteBusy, setInviteBusy] = useState(false);
  async function respondToInvite(accept: boolean) {
    setInviteBusy(true);
    try {
      if (accept) await api.join(room.id); else await api.op('leave', { roomId: room.id });
      const rooms = await api.rooms();
      if (useStore.getState().session === session) useStore.setState({ rooms, ...(accept ? {} : { activeRoom: null }) });
    } catch (error) { useStore.getState().setError(error); }
    finally { setInviteBusy(false); }
  }
  const typists = useStore(s => s.typing[room.id]), receipts = useStore(s => s.receipts[room.id]);
  const [clock, setClock] = useState(Date.now());
  useEffect(() => { if (!typists?.users.length) return; setClock(Date.now()); const timer = setInterval(() => setClock(Date.now()), 2000); return () => clearInterval(timer); }, [typists]);
  const messagesById = useMemo(() => new Map(messages.map(message => [message.id, message])), [messages]);
  const membersById = useMemo(() => new Map(Object.entries(profiles ?? {})), [profiles]);
  const saved=useRef(savedViewport(session,room.id)),restoring=useRef(!!saved.current&&!saved.current.bottom),userScrollUntil=useRef(0);
  const draftReady = useRef(false), draftBody = useRef(''), editing = useRef(false), scroll = useRef<HTMLDivElement>(null), stick = useRef(saved.current?.bottom??true), initialScroll = useRef(true), typingAt = useRef(0);
  const receiptSignature=JSON.stringify(receipts??{});
  useLayoutEffect(()=>()=>{if(scroll.current&&!restoring.current)rememberViewport(session,room.id,scroll.current,stick.current);},[room.id,session]);
  const lastReadSent=useRef('');
  function markVisibleRead(){const last=messages.at(-1);if(last&&stick.current&&!find&&readingVisible()&&lastReadSent.current!==last.id){lastReadSent.current=last.id;void api.read(room.id,last.id).catch(()=>{lastReadSent.current='';});}}
  const [away, setAway] = useState(!stick.current);
  function onTimelineScroll() {
    const el = scroll.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (Date.now() < userScrollUntil.current || (!restoring.current && distance <= 2)) {
      stick.current = distance < 120;
      initialScroll.current = restoring.current = false;
      markVisibleRead();
    }
    setAway(!stick.current && distance >= 120);
    if (!restoring.current) rememberViewport(session, room.id, el, stick.current);
  }
  function jumpToLatest() {
    focusMessage.current = null;
    restoring.current = initialScroll.current = false;
    userScrollUntil.current = 0;
    stick.current = true;
    setFind(''); setSearchOpen(false); setAway(false);
    const el = scroll.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      rememberViewport(session, room.id, el, true);
    }
    markVisibleRead();
  }
  draftBody.current = body; editing.current = edit !== null;
  useEffect(() => registerUpdatePreparation(async () => { if (draftReady.current && !editing.current) await api.saveDraft(room.id, draftBody.current); }), [room.id]);
  const filtered = useMemo(() => messages.filter(m => !find || m.body.toLocaleLowerCase().includes(find.toLocaleLowerCase())), [messages, find]);
  const list = useRef<HTMLDivElement>(null);
  const [listOffset, setListOffset] = useState(0);
  const rows = useVirtualizer({ count: filtered.length, getScrollElement: () => scroll.current, estimateSize: () => 58, overscan: 10, getItemKey: i => filtered[i].id, scrollMargin: listOffset });
  const totalSize = rows.getTotalSize();
  const e2eeEnabled = useStore(s => s.encryption.enabled);
  const blocked = room.encryption === 'encrypted' && !e2eeEnabled;
  useReadingRoom(!blocked && !away && !find && room.membership === 'joined' ? room.id : null);
  const chatConnection = useStore(s => s.connection);
  useEffect(()=>{if(!blocked&&chatConnection==='online')void useStore.getState().refreshReads(room.id).catch(()=>{});},[room.id,session,receiptSignature,blocked,chatConnection]);
  useEffect(() => {
    if (chatConnection === 'online' && !blocked && room.membership === 'joined') void useStore.getState().load(room.id).catch(e => useStore.getState().setError(e));
  }, [chatConnection, blocked, room.id, room.membership]);

  useEffect(() => {
    if (room.membership !== 'joined' || blocked) { setLoading(false); return; }
    let cancelled = false; setLoading(true);
    void useStore.getState().load(room.id).catch(e => { if (!cancelled) useStore.getState().setError(e); }).finally(() => { if (!cancelled) setLoading(false); });
    void api.draft(room.id).then(value => { if (!cancelled) { const shared=takeSharedText(room.id);setBody([value,shared].filter(Boolean).join('\n')); draftReady.current = true; } }).catch(e => useStore.getState().setError(e));
    return () => {
      cancelled = true;
      if (draftReady.current && !editing.current) void api.saveDraft(room.id, draftBody.current).catch(() => {});
    };
  }, [room.id, room.membership, blocked]);
  useEffect(()=>{if(incomingText&&draftReady.current&&!edit){const text=takeSharedText(room.id);if(text)setBody(current=>[current,text].filter(Boolean).join('\n'));}},[incomingText,edit,room.id]);
  useEffect(() => {
    if (!draftReady.current || edit) return;
    const timer = window.setTimeout(() => { void api.saveDraft(room.id, body).catch(e => useStore.getState().setError(e)); }, 400);
    return () => window.clearTimeout(timer);
  }, [room.id, body, edit]);
  useLayoutEffect(() => {
    if (!scroll.current || !list.current) return;
    const viewport = scroll.current, element = list.current;
    const measure = () => {
      setListOffset(Math.round(element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop));
      if(stick.current) viewport.scrollTop=viewport.scrollHeight;
      setAway(!stick.current && viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight >= 120);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(viewport); observer.observe(element); if(viewport.firstElementChild)observer.observe(viewport.firstElementChild); measure();
    return () => observer.disconnect();
  }, [blocked, room.membership]);
  useLayoutEffect(() => {
    if (focusMessage.current) {
      const index = filtered.findIndex(message => message.id === focusMessage.current);
      if (index >= 0) { restoring.current=false;stick.current = false; initialScroll.current = false; focusMessage.current = null; requestAnimationFrame(() => rows.scrollToIndex(index, { align: 'center' })); return; }
    }
    if(restoring.current&&saved.current){const position=saved.current,index=filtered.findIndex(m=>m.id===position.id);if(index<0){if(loading)return;restoring.current=false;stick.current=true;}else{rows.scrollToIndex(index,{align:'start'});let frame=0,attempt=0;const finish=()=>{const el=scroll.current;const anchor=el?[...el.querySelectorAll<HTMLElement>('[data-event-id]')].find(row=>row.dataset.eventId===position.id):undefined;if(el&&anchor){el.scrollTop+=anchor.getBoundingClientRect().top-el.getBoundingClientRect().top-position.offset;restoring.current=false;initialScroll.current=false;}else if(++attempt<5)frame=requestAnimationFrame(finish);};frame=requestAnimationFrame(finish);return()=>cancelAnimationFrame(frame);}}
    if (!filtered.length || (!stick.current && !initialScroll.current)) return;
    const frame = requestAnimationFrame(() => { if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight; });
    initialScroll.current = false;
    return () => cancelAnimationFrame(frame);
  }, [filtered, totalSize, listOffset, pending.length,loading]);
  useEffect(() => {
    if(!blocked)markVisibleRead();
    const focus=()=>{if(!blocked)markVisibleRead();};
    window.addEventListener('focus',focus);
    document.addEventListener('visibilitychange',focus);
    document.addEventListener('close',focus,true);
    return()=>{
      window.removeEventListener('focus',focus);
      document.removeEventListener('visibilitychange',focus);
      document.removeEventListener('close',focus,true);
    };
  }, [room.id, messages, blocked, find]);
  async function older() {
    if (loading) return;
    setLoading(true); stick.current = false;
    const first = rows.getVirtualItems()[0];
    const anchor = first ? filtered[first.index]?.id : undefined;
    try {
      await useStore.getState().load(room.id, true);
      if (anchor) requestAnimationFrame(() => {
        if (stick.current) return;
        const updated = projectTimeline(useStore.getState().events[room.id] ?? []);
        const index = updated.findIndex(m => m.id === anchor); if (index >= 0) rows.scrollToIndex(index, { align: 'start' });
      });
    } catch (e) { useStore.getState().setError(e); } finally { setLoading(false); }
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if ((!body.trim() && (edit || !files.length)) || sending || blocked || !canSend) return;
    setSending(true); const value = body;
    try {
      let success = true;
      if (edit) { await api.edit(room.id, edit.id, value); setEdit(null); }
      else if(files.length){success=enqueueFiles(room.id,files,value,reply?.id);if(success)takeAttachments(room.id);}
      else if (markdown && !reply) { await api.op('formatted', { roomId: room.id, body: value, txn: crypto.randomUUID() }); }
      else success = await useStore.getState().send(room.id, value, reply?.id);
      if (success) { setBody(current => current === value ? '' : current); setReply(null); await api.saveDraft(room.id, ''); stick.current = true; }
    } catch (e) { useStore.getState().setError(e); } finally { setSending(false); }
  }
  const subtitle = typists && typists.expires > clock && typists.users.length ? `${typists.users.map(id => userTitle(id, profiles?.[id]?.name || 'Участник', contactNames)).join(', ')} печатает…` : room.membership === 'invited' ? 'Вас пригласили' : !room.directUserId ? memberLabel(room.members) : '';
  return <section className={`chat-panel ${room.directUserId?'direct-chat':'group-chat'}`} onDragOver={e => { if (e.dataTransfer.types.includes('Files')) e.preventDefault(); }} onDrop={e => { if(e.dataTransfer.files.length){e.preventDefault();if(!blocked&&canSend&&!edit)attachFiles(room.id,[...e.dataTransfer.files]);} }}>
    {!selecting && <header className="chat-header">
      <button className="icon-button back-button" aria-label="Назад к чатам" onClick={() => useStore.getState().select(null)}><ArrowLeft/></button>
      <div className="chat-identity">
        <button className={`chat-avatar ${room.directUserId?'':'group-chat-avatar'}`} aria-label={room.directUserId?'Профиль собеседника':'Профиль группы'} onClick={() => room.directUserId?setPerson(room.directUserId):toggleInfo()}><Avatar name={room.name} url={room.avatarUrl} size="small"/></button>
        <button className="chat-heading" onClick={toggleInfo} aria-label={`О чате ${room.name}`}><h2>{room.name}</h2>{subtitle&&<span>{subtitle}</span>}</button>
      </div>
      <ChatMenu room={room} blocked={blocked} openEncryption={openEncryption} openSearch={()=>setSearchOpen(true)} openInfo={toggleInfo} format={{enabled:markdown,disabled:files.length>0||!canSend,toggle:()=>setMarkdown(!markdown)}}/>
    </header>}
    {!blocked&&room.membership==='joined'&&<PinnedBar roomId={room.id} locate={(id,event)=>{
      setHighlight(id);const index=filtered.findIndex(message=>message.id===id);stick.current=false;initialScroll.current=false;
      if(index>=0)rows.scrollToIndex(index,{align:'center'});
      else{focusMessage.current=id;setFind('');if(event)useStore.setState(state=>({events:{...state.events,[room.id]:mergeEvents(state.events[room.id]??[],[event])}}));}
    }}/>}
    {selecting && <div className="selection-toolbar" role="toolbar" aria-label="Выбранные сообщения"><strong>Выбрано: {selectedMessages.length} / 100</strong><button className="text-button" aria-label="Выделить загруженные" onClick={() => setSelected(new Set(eligible.slice(0,100).map(message => message.id)))}><CheckCheck size={17}/><span>Выделить загруженные</span></button><button className="text-button" aria-label="Переслать выбранные" disabled={!selectedMessages.length} onClick={() => setForward(selectedMessages)}><Forward size={17}/><span>Переслать выбранные</span></button><button className="icon-button" aria-label="Отменить выделение" onClick={clearSelection}><X size={19}/></button></div>}
    {searchOpen && <div className="chat-search"><Search size={17}/><input autoFocus placeholder="Поиск в загруженной истории" value={find} onChange={e => setFind(e.target.value)}/>{room.encryption !== 'encrypted' && <button className="text-button" disabled={find.trim().length < 2} onClick={() => setServerSearch(true)}>Вся история</button>}<button className="icon-button" aria-label="Закрыть поиск" onClick={() => { setSearchOpen(false); setFind(''); }}><X size={18}/></button></div>}
    {room.membership === 'invited' ? <div className="chat-state"><Users size={42}/><h2>Приглашение в комнату</h2><p>{room.name}</p>{room.inviter && <p>{userTitle(room.inviter.userId, room.inviter.name, contactNames)} приглашает вас</p>}<button className="primary" disabled={inviteBusy} onClick={() => { void respondToInvite(true); }}>Вступить</button><button className="text-button" disabled={inviteBusy} onClick={() => { void respondToInvite(false); }}>Отклонить приглашение</button></div> : blocked ? <div className="chat-state"><LockKeyhole size={44}/><h2>Зашифрованная комната</h2><p>Откройте доступные сообщения сейчас.<br/>Ключи для старой истории можно подключить позже.</p><button className="primary" onClick={openEncryption}>Открыть зашифрованные комнаты</button></div> : <>
      <div className="timeline-frame">
      <div className="timeline" ref={scroll} onWheel={()=>{userScrollUntil.current=Date.now()+1000;}} onTouchStart={()=>{userScrollUntil.current=Date.now()+1000;}} onTouchMove={()=>{userScrollUntil.current=Date.now()+1000;}} onPointerDown={()=>{userScrollUntil.current=Date.now()+1000;}} onKeyDown={()=>{userScrollUntil.current=Date.now()+1000;}} onScroll={onTimelineScroll} aria-label="Сообщения">
        <div className="timeline-content">
        <div className="history-control"><button className="text-button" disabled={loading || cursor === null} onClick={() => { void older(); }}>{loading ? 'Загружаем историю…' : cursor === null ? 'Начало доступной истории' : 'Загрузить более ранние'}</button></div>
        {!messages.length && !loading && <div className="chat-state small-state"><MessageCircle size={38}/><p>Начните разговор</p></div>}
        <div className="message-list" ref={list} style={{ height: totalSize }}>
          {rows.getVirtualItems().map(row => {
            const message = filtered[row.index], previous = filtered[row.index - 1];
            const mine = message.sender === session.userId;
            const joinsPrevious = sameMessageGroup(previous, message);
            const joinsNext = sameMessageGroup(message, filtered[row.index + 1]);
            const member = membersById.get(message.sender);
            const sender = userTitle(message.sender, (mine ? ownProfile?.displayName : undefined) || member?.name || 'Участник', contactNames);
            return <div ref={rows.measureElement} data-index={row.index} data-event-id={message.id} key={message.id} className={`message-slot ${joinsPrevious ? 'group-continuation' : 'group-start'}`} style={{ transform: `translateY(${row.start - listOffset}px)` }}>
              {(!previous || date(previous.ts) !== date(message.ts)) && <div className="date-divider"><span>{date(message.ts)}</span></div>}
              <div className={`message-row ${selected.has(message.id) ? 'selected-message' : ''} ${mine ? 'outgoing' : 'incoming'} ${joinsNext ? '' : 'group-end'}`}>
              <input hidden={!selecting} className="select-message" type="checkbox" aria-label={`Выбрать: ${message.body.slice(0,70)}`} checked={selected.has(message.id)} disabled={message.deleted || message.encrypted || (!selected.has(message.id) && selected.size >= 100)} onChange={() => selectMessage(message)}/>
              <span className="message-avatar" role="img" aria-label={mine?"Мой аватар":`Аватар ${sender}`}>{!joinsNext && <Avatar name={sender} url={mine && ownProfile ? ownProfile.avatarUrl : member?.avatarUrl} size="tiny"/>}</span>
              <article className={`bubble ${mine ? 'mine' : ''} ${message.deleted ? 'deleted' : ''} ${highlight === message.id ? 'highlight' : ''}`} onPointerDown={event=>{if(!selecting)messagePress.begin(event,target=>setContext({...target,message}));}} onPointerMove={messagePress.move} onPointerUp={messagePress.cancel} onPointerCancel={messagePress.cancel} onClickCapture={messagePress.click} onClick={e => { if (selecting && !(e.target as HTMLElement).closest('button,a,input,audio,video')) selectMessage(message); }} tabIndex={0} onContextMenu={e => openMessageMenu(message,e)} aria-label={`Сообщение от ${message.sender}`}>
                {!mine && !joinsPrevious && <button className="sender" onClick={() => setPerson(message.sender)}>{sender}</button>}
                {message.replyTo && <blockquote>{messagesById.get(message.replyTo)?.body ?? 'Ответ на более раннее сообщение'}</blockquote>}
                {message.poll && <PollView roomId={room.id} message={message}/>}
                {message.attachment && <MediaView attachment={message.attachment}/>}
                <div className="message-body"><div className="message-text">{!message.poll&&(!message.attachment||message.attachment.caption)&&<FormattedText html={message.formattedBody} fallback={message.attachment?.caption??message.body} onMention={setPerson}/>}</div><span className="message-meta">{message.edited && 'изменено · '}{time(message.ts)}{mine && <button className="read-status" aria-label="Кто прочитал сообщение" onClick={()=>setAudience({message,mode:'read'})}>{readersFor(message,positions??{}).some(user=>user!==session.userId)?<CheckCheck size={14} aria-label="Прочитано"/>:<Check size={14} aria-label="Отправлено на сервер"/>}</button>}</span></div>
                {message.reactions.length > 0 && <div className="reactions">{message.reactions.map(r => <button key={r.key} aria-label={`Кто поставил ${r.key}`} onClick={()=>setAudience({message,mode:'reactions',emoji:r.key})}>{r.key} {r.count}</button>)}</div>}
                {!selecting && !message.deleted && !message.encrypted && <><div className="message-actions">
                  <button title="Ответить" aria-label="Ответить" onClick={() => { setReply(message); setEdit(null); }}><Reply size={15}/></button>
                  <button title="Реакция 👍" aria-label="Реакция 👍" onClick={() => { void api.react(room.id, message.id, '👍').catch(e => useStore.getState().setError(e)); }}>👍</button>
                  <button title="Переслать" aria-label="Переслать" disabled={!!message.poll} onClick={() => setForward([message])}><Forward size={15}/></button>
                  <button title="Ещё действия" aria-label="Ещё действия" onClick={e => openMessageMenu(message,e)}>···</button>
                  {mine && <>{!message.attachment&&!message.poll && <button title="Редактировать" aria-label="Редактировать" disabled={files.length>0} onClick={() => { setEdit(message); setReply(null); setBody(message.body); }}><Pencil size={14}/></button>}<button title="Удалить" aria-label="Удалить" onClick={() => setDeleting(message)}><Trash2 size={14}/></button></>}
                </div></>}
              </article>
              </div>
            </div>;
          })}
        </div>
        {pending.map(p => <div className="pending-wrap message-row outgoing" key={p.txn}><span className="message-avatar" role="img" aria-label="Мой аватар"><Avatar name={ownProfile?.displayName||session.userId} url={ownProfile?.avatarUrl??profiles?.[session.userId]?.avatarUrl} size="tiny"/></span><div className="bubble mine pending"><p>{p.body}</p><span className="message-meta">{p.status === 'failed' ? 'Не отправлено' : p.status === 'sent' ? <><CheckCheck size={13}/>На сервере, ждём синхронизации</> : 'Отправляем…'}</span>{p.status === 'failed' && <button className="text-button" onClick={() => { void useStore.getState().send(p.roomId, p.body, p.replyTo, p.txn).then(success => { if (success) { setBody(current => current === p.body ? '' : current); stick.current = true; } }); }}>Повторить</button>}</div></div>)}
        <OutgoingFiles roomId={room.id}/>
        </div>
      </div>
      {away && <button type="button" className="jump-latest" title="К последним сообщениям" aria-label="К последним сообщениям" onClick={jumpToLatest}><ArrowDown size={23}/></button>}
      </div>
      {(reply || edit) && <div className="composer-context"><Reply size={20}/><span><strong>{edit ? 'Редактирование' : 'Ответ'}</strong><small>{(edit ?? reply)?.body}</small></span><button className="icon-button" aria-label="Отменить ответ или редактирование" onClick={() => { if (edit) setBody(''); setEdit(null); setReply(null); }}><X size={17}/></button></div>}
      {recording && <VoiceRecorder roomId={room.id} close={() => setRecording(false)}/>}
      {emoji && <EmojiPanel trigger={emojiTrigger} close={()=>setEmoji(false)} select={value=>{const input=document.querySelector<HTMLTextAreaElement>('.composer textarea');const start=input?.selectionStart??body.length,end=input?.selectionEnd??body.length;setBody(current=>current.slice(0,start)+value+current.slice(end));requestAnimationFrame(()=>{input?.focus();input?.setSelectionRange(start+value.length,start+value.length);});}}/>}
      {!canSend && <AttachedFiles roomId={room.id}/>}
      {!canSend && <div className="channel-readonly"><LockKeyhole size={16}/>В этой комнате публиковать сообщения могут только участники с правами на отправку.</div>}
      {canSend && <form className="composer" onSubmit={submit}>
        {!edit&&<AttachedFiles roomId={room.id}/>}
        <input type="file" multiple ref={fileInput} className="sr-only" aria-label="Файлы для отправки" onChange={e=>{if(!edit)attachFiles(room.id,[...e.target.files||[]]);e.target.value='';}}/>
        <button type="button" className="icon-button attach-button" aria-label="Прикрепить файл" disabled={!!edit} onClick={() => fileInput.current?.click()}><Paperclip size={22}/></button>
        <ComposerInput aria-label="Сообщение" placeholder="Написать сообщение…" value={body} rows={1} maxLength={16000} onChange={e => {
          setBody(e.target.value);
          if (Date.now() - typingAt.current > 5000) { typingAt.current = Date.now(); void api.typing(room.id, true).catch(() => {}); }
        }} onPaste={e => { const pasted = [...e.clipboardData.files]; if (pasted.length) { e.preventDefault();if(!edit)attachFiles(room.id,pasted); } }} onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void submit(e); } }}/>
        <button type="button" className={`format-toggle ${markdown&&!files.length ? 'accent' : ''}`} title="Отправлять с форматированием Markdown" aria-label="Форматирование Markdown" aria-pressed={markdown&&!files.length} disabled={files.length>0} onClick={() => setMarkdown(!markdown)}>Aa</button>
        <button ref={emojiTrigger} type="button" className="icon-button emoji-button" aria-label="Эмодзи" aria-haspopup="dialog" aria-expanded={emoji} onClick={() => setEmoji(!emoji)}><Smile size={22}/></button>
        {!body.trim()&&!files.length && <button type="button" className="icon-button voice-button" aria-label="Записать голосовое" onClick={() => setRecording(true)}><Mic size={22}/></button>}
        <button type="submit" className={`send-button ${!body.trim()&&!files.length&&!edit?'empty-send':''}`} aria-label={edit ? 'Сохранить изменение' : 'Отправить'} disabled={sending||(!body.trim()&&(!!edit||!files.length))}>{edit ? <Check size={21}/> : <Send size={21}/>}</button>
      </form>}
    </>}
    {deleting && <Modal title="Удалить сообщение?" close={() => setDeleting(null)}><p>Сообщение будет удалено для участников комнаты через Matrix.</p><div className="modal-actions"><button className="text-button" onClick={() => setDeleting(null)}>Отмена</button><button className="danger" onClick={() => { void api.redact(room.id, deleting.id).then(() => setDeleting(null)).catch(e => useStore.getState().setError(e)); }}>Удалить</button></div></Modal>}
    {forward && <ForwardDialog messages={forward} sourceRoom={room.id} close={() => setForward(null)} completed={clearSelection}/>}
    {person && <PersonProfile userId={person} close={() => setPerson('')}/>}
    {audience&&<MessageAudience roomId={room.id} {...audience} close={()=>setAudience(null)} profile={id=>{setAudience(null);setPerson(id);}}/>}
    {serverSearch && <HistorySearch room={room} initial={find} close={() => setServerSearch(false)} locate={event => { focusMessage.current = event.event_id; setHighlight(event.event_id); setFind(''); useStore.setState(s => ({ events: { ...s.events, [room.id]: mergeEvents(s.events[room.id] ?? [], [event]) } })); }}/>}
    {context && <MessageMenu target={context} close={()=>setContext(null)} react={value=>{void api.react(room.id,context.message.id,value).then(()=>setContext(null)).catch(e=>useStore.getState().setError(e));}}>
      {!context.message.deleted && !context.message.encrypted && <>
        <button role="menuitem" disabled={!canSend} onClick={()=>{setReply(context.message);setEdit(null);setContext(null);composerFocus();}}><Reply size={18}/>Ответить</button>
        <button role="menuitem" onClick={()=>{void api.op('pin',{roomId:room.id,eventId:context.message.id,pinned:true}).then(()=>setContext(null)).catch(e=>useStore.getState().setError(e));}}><Pin size={18}/>Закрепить</button>
        <button role="menuitem" onClick={()=>{void navigator.clipboard.writeText(context.message.body).then(()=>setContext(null)).catch(e=>useStore.getState().setError(e));}}><Copy size={18}/>Копировать текст</button>
        <button role="menuitem" disabled={!!context.message.poll} onClick={()=>{setForward([context.message]);setContext(null);}}><Forward size={18}/>Переслать</button>
        {context.message.sender===session.userId && <>
          {!context.message.attachment&&!context.message.poll && <button role="menuitem" disabled={!canSend||files.length>0} onClick={()=>{setEdit(context.message);setReply(null);setBody(context.message.body);setContext(null);composerFocus();}}><Pencil size={18}/>Редактировать</button>}
          <button role="menuitem" className="context-delete" onClick={()=>{setDeleting(context.message);setContext(null);}}><Trash2 size={18}/>Удалить</button>
        </>}
        <button role="menuitem" onClick={()=>{setSelecting(true);selectMessage(context.message);setContext(null);}}><CircleCheck size={18}/>{selected.has(context.message.id)?'Снять выделение':'Выделить сообщение'}</button>
      </>}
      <button role="menuitem" onClick={()=>{setAudience({message:context.message,mode:'read'});setContext(null);}}><CheckCheck size={18}/>Кто прочитал</button>
      <button role="menuitem" onClick={()=>{setAudience({message:context.message,mode:'reactions'});setContext(null);}}>Реакции</button>
    </MessageMenu>}

  </section>;
}

const Chat = memo(ChatView, (previous, next) => previous.showInfo === next.showInfo && previous.toggleInfo === next.toggleInfo && previous.openEncryption === next.openEncryption && (Object.keys({...previous.room, ...next.room}) as (keyof RoomSummary)[]).every(key => previous.room[key] === next.room[key]));

export default function App() {
  const incomingShare = useIncomingShare();
  const session = useStore(s => s.session), serverRooms = useStore(s => s.rooms), activeRoom = useStore(s => s.activeRoom), error = useStore(s => s.error), connection = useStore(s => s.connection);
  const [booting, setBooting] = useState(nativeAvailable()), [search, setSearch] = useState(''), [tab, setTab] = useState('all');
  const [creating, setCreating] = useState(false), [settings, setSettings] = useState(false), [info, setInfo] = useState(false);
  const [theme, setThemeValue] = useState(localStorage.getItem('matrixgram.theme') ?? 'light');
  const [pins, setPins] = useState<string[]>([]);
  const [peopleOpen, setPeopleOpen] = useState(false), [foldersOpen, setFoldersOpen] = useState(false), [encryptionOpen, setEncryptionOpen] = useState(false);
  const [activeFolder, setActiveFolder] = useState<string | null>(null);
  const [directoryOpen, setDirectoryOpen] = useState(false);
  const allEvents = useStore(s => s.events);
  useEffect(() => { clearMediaCache(); }, [session]);
  useEffect(() => {
    if(!session)return;
    let cancelled=false;
    const initial=useStore.getState().ownProfile;
    void api.op<Profile>('profile').then(ownProfile=>{if(!cancelled && useStore.getState().session===session && ownProfile.userId===session.userId && useStore.getState().ownProfile===initial)useStore.setState({ownProfile});}).catch(()=>{});
    return ()=>{cancelled=true;};
  },[session]);
  useEffect(() => { setInfo(false); setCreating(false); setSettings(false); setPeopleOpen(false); setFoldersOpen(false); setEncryptionOpen(false); setDirectoryOpen(false); setActiveFolder(null); setSearch(''); setTab('all'); }, [session]);
  useEffect(() => { document.documentElement.style.setProperty('--ui-scale', String((Number(localStorage.getItem('matrixgram.scale')) || 100) / 100)); document.documentElement.dataset.background = localStorage.getItem('matrixgram.background') || 'plain'; }, []);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    const stored = Number(localStorage.getItem('matrixgram.sidebarWidth'));
    return Number.isFinite(stored) && stored >= 280 && stored <= 640 ? stored : 380;
  });
  const resizeStart = useRef<{ x: number; width: number } | null>(null);
  const resizeSidebar = (value: number) => {
    const width = Math.max(280, Math.min(640, value));
    setSidebarWidth(width); localStorage.setItem('matrixgram.sidebarWidth', String(width));
  };
  const folders = useStore(s => s.folders), encryption = useStore(s => s.encryption);
  const contactNames = useStore(s => s.contactNames);
  const rooms = useMemo(() => serverRooms.map(room => presentRoom(room, allEvents[room.id] || emptyEvents, encryption.enabled, contactNames)), [serverRooms, allEvents, encryption.enabled, contactNames]);
  const pinKey = `matrixgram.pins.${session?.homeserver}.${session?.userId}`;
  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('matrixgram.theme', theme); }, [theme]);
  useEffect(() => { try { const value: unknown = JSON.parse(localStorage.getItem(pinKey) ?? '[]'); setPins(Array.isArray(value) ? value.filter(v => typeof v === 'string') : []); } catch { setPins([]); } }, [pinKey]);
  useEffect(() => { if (session) void useStore.getState().loadFeatures().catch(e => useStore.getState().setError(e)); }, [session]);
  useEffect(() => { if (activeFolder && !folders.some(f => f.id === activeFolder)) setActiveFolder(null); }, [folders, activeFolder]);
  useEffect(() => {
    if (!nativeAvailable()) return;
    let disposed = false; const cleanup: (() => void)[] = [];
    void (async () => {
      const unlisten = await onUpdate((key, update) => { if (!disposed) useStore.getState().apply(key, update); }); cleanup.push(unlisten);
      const unconnect = await onConnection((key, message) => { const s = useStore.getState().session; if (s && `${s.userId}|${s.deviceId}` === key) useStore.setState({ connection: 'reconnecting', error: message }); }); cleanup.push(unconnect);
      if (disposed) { cleanup.forEach(fn => fn()); return; }
      const saved = await api.bootstrap();
      if (disposed) return;
      useStore.getState().setSession(saved);
      if (saved) await useStore.getState().loadInitialRooms(saved);
    })().catch(e => { if (!disposed) useStore.getState().setError(e); }).finally(() => { if (!disposed) setBooting(false); });
    return () => { disposed = true; cleanup.forEach(fn => fn()); };
  }, []);
  useNotificationContext();
  useEffect(() => {
    if (!session) return;
    let hidden = document.hidden;
    const resume = () => {
      if (document.hidden) { hidden = true; return; }
      if (!hidden) return;
      hidden = false;
      const state = useStore.getState();
      if (state.session !== session) return;
      // Sync may have advanced on the native side while Android suspended JS.
      if (state.activeRoom && state.rooms.some(r => r.id === state.activeRoom && r.membership === 'joined' && (r.encryption !== 'encrypted' || state.encryption.enabled))) {
        void state.hydrate(state.activeRoom, true);
      }
      void api.rooms().then(rooms => {
        const current = useStore.getState();
        if (current.session === session && current.rooms === state.rooms) useStore.setState({rooms});
      }).catch(() => {});
    };
    document.addEventListener('visibilitychange', resume);
    return () => document.removeEventListener('visibilitychange', resume);
  }, [session]);
  const originals = useMemo(() => new Map(serverRooms.map(room => [room.id, room])), [serverRooms]);
  const room = rooms.find(r => r.id === activeRoom);
  const shown = useMemo(() => {
    const folder = folders.find(f => f.id === activeFolder);
    return filterRooms(rooms, originals, search, tab, pins, folder);
  }, [rooms, originals, search, tab, pins, folders, activeFolder]);
  const toggleInfo = useCallback(() => setInfo(value => !value), []);
  const openEncryption = useCallback(() => setEncryptionOpen(true), []);
  if (!session) return <Login loading={booting}/>;
  function togglePin(id: string) { const value = pins.includes(id) ? pins.filter(p => p !== id) : [...pins, id]; setPins(value); localStorage.setItem(pinKey, JSON.stringify(value)); }
  const unreadChats = rooms.filter(r => r.unread > 0 || r.membership === 'invited').length;
  return <main className={`app-shell ${activeRoom ? 'has-active' : ''} ${info && room ? 'with-info' : ''}`} style={{ '--sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
    <h1 className="sr-only">MatrixGram</h1>
    <nav className="rail" aria-label="Главное меню">
      <button className="rail-menu" aria-label="Настройки" onClick={() => setSettings(true)}><Menu size={23}/></button>
      <div className="rail-folders">
        <button className={`rail-button ${tab === 'all' && !activeFolder ? 'active' : ''}`} aria-label="Все чаты" aria-pressed={tab === 'all' && !activeFolder} onClick={() => { setTab('all'); setActiveFolder(null); }}><MessageCircle size={27}/><span>Все чаты</span>{unreadChats > 0 && <b className="rail-badge" aria-hidden="true">{unreadChats}</b>}</button>
        {folders.map(folder => <button key={folder.id} className={`rail-button ${activeFolder === folder.id ? 'active' : ''}`} aria-label={folder.name} title={folder.name} aria-pressed={activeFolder === folder.id} onClick={() => { setActiveFolder(folder.id); setTab('all'); }}><Folder size={25}/><span>{folder.name}</span></button>)}
        <button className={`rail-button ${tab === 'unread' && !activeFolder ? 'active' : ''}`} aria-label="Новые" aria-pressed={tab === 'unread' && !activeFolder} onClick={() => { setTab('unread'); setActiveFolder(null); }}><MessageCircle size={25}/><span>Новые</span></button>
        <button className={`rail-button ${tab === 'pinned' && !activeFolder ? 'active' : ''}`} aria-label="Закреплённые чаты" aria-pressed={tab === 'pinned' && !activeFolder} onClick={() => { setTab('pinned'); setActiveFolder(null); }}><Pin size={23}/><span>Закреп.</span></button>
        <button className="rail-button manage-folders" onClick={() => setFoldersOpen(true)} aria-label="Настроить ПАПКИ"><Folder size={24}/><span>ПАПКИ</span></button>
        <button className="rail-button" aria-label="Каталог комнат" onClick={() => setDirectoryOpen(true)}><Globe size={24}/><span>Каталог</span></button>
      </div>
      <div className="rail-spacer"/><button className="rail-button" aria-label="Сменить тему" onClick={() => setThemeValue(theme === 'light' ? 'dark' : 'light')}>{theme === 'light' ? <Moon size={21}/> : <Sun size={21}/>}</button>
    </nav>
    <aside className="sidebar" aria-label="Чаты">
      <div className="sidebar-toolbar"><button className="icon-button mobile-settings" aria-label="Настройки" onClick={() => setSettings(true)}><Menu size={22}/></button><label className="search-field"><Search size={18}/><input placeholder="Поиск" value={search} onChange={e => setSearch(e.target.value)} aria-label="Найти чат"/></label><button className="icon-button" aria-label="Поиск пользователей" title="Поиск людей по имени" onClick={() => setPeopleOpen(true)}><Users size={21}/></button><button className="icon-button" aria-label="Новая комната" title="Новая комната" onClick={() => setCreating(true)}><Pencil size={20}/></button></div>
      <section className="mobile-folders" aria-label="ПАПКИ"><div className="folder-tabs"><button className={activeFolder === null && tab === 'all' ? 'active' : ''} onClick={() => { setActiveFolder(null); setTab('all'); }}>Все чаты</button><button className={tab === 'unread' ? 'active' : ''} onClick={() => { setActiveFolder(null); setTab('unread'); }}>Новые</button><button aria-label="Закреплённые чаты" className={tab === 'pinned' ? 'active' : ''} onClick={() => { setActiveFolder(null); setTab('pinned'); }}><Pin size={15}/></button>{folders.map(folder => <button key={folder.id} className={activeFolder === folder.id ? 'active' : ''} onClick={() => { setActiveFolder(folder.id); setTab('all'); }}>{folder.name}</button>)}</div><button className="text-button" aria-label="Настроить ПАПКИ" onClick={() => setFoldersOpen(true)}>ПАПКИ</button></section>
      <Invitations open={() => { setTab('invites'); setActiveFolder(null); setSearch(''); }}/>
      <RoomList rooms={shown} selected={activeRoom} pins={pins} select={id => useStore.getState().select(id)} togglePin={togglePin}/>
      <button className={`encryption-side-button ${encryption.enabled ? 'enabled' : ''}`} aria-label="Открыть зашифрованные комнаты" onClick={() => setEncryptionOpen(true)}><KeyRound size={17}/><span><strong>Открыть зашифрованные комнаты</strong></span></button>
      {connection !== 'online' && <div className="connection" role="status"><WifiOff size={14}/><span>{connection === 'reconnecting' ? 'Переподключение…' : 'Синхронизация…'}</span></div>}
      <div className="sidebar-resizer" role="separator" tabIndex={0} aria-label="Ширина списка чатов" aria-orientation="vertical" aria-valuemin={280} aria-valuemax={640} aria-valuenow={sidebarWidth}
        onPointerDown={e => { resizeStart.current = { x: e.clientX, width: sidebarWidth }; e.currentTarget.setPointerCapture(e.pointerId); }}
        onPointerMove={e => { if (resizeStart.current) resizeSidebar(resizeStart.current.width + e.clientX - resizeStart.current.x); }}
        onPointerUp={e => { resizeStart.current = null; e.currentTarget.releasePointerCapture(e.pointerId); }} onLostPointerCapture={() => { resizeStart.current = null; }}
        onKeyDown={e => { if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) { e.preventDefault(); resizeSidebar(e.key === 'Home' ? 280 : e.key === 'End' ? 640 : sidebarWidth + (e.key === 'ArrowRight' ? 20 : -20)); } }}/>
    </aside>
    {room ? <Chat key={`chat:${room.id}`} room={room} showInfo={info} toggleInfo={toggleInfo} openEncryption={openEncryption}/> : <section className="welcome"><div className="welcome-icon"><MessageCircle size={50} strokeWidth={1.4}/></div><span className="eyebrow">ОБЩЕНИЕ БЕЗ ЛИШНЕГО</span><h2>На связи.<br/>В своей сети.</h2><p>Выберите чат слева<br/>или начните новый разговор.</p><button className="primary" onClick={() => setCreating(true)}><Plus size={18}/>Новая комната</button><span className="welcome-server"><span/>{session.homeserver.replace('https://', '').replace(/\/$/, '')}</span></section>}
    {room && info && <RoomInfo key={`info:${room.id}`} room={room} messages={projectTimeline(allEvents[room.id] ?? [])} close={() => setInfo(false)}/>}
    {error && <div className="toast" role="alert"><CircleAlert size={20}/><span>{error}</span><button className="icon-button" aria-label="Закрыть уведомление" onClick={() => useStore.getState().setError(null)}><X size={18}/></button></div>}
    {creating && <CreateRoom close={() => setCreating(false)}/>}
    {settings && <Preferences close={() => setSettings(false)} theme={theme} setTheme={setThemeValue} openDirectory={() => { setSettings(false); setDirectoryOpen(true); }}/>}
    {peopleOpen && <PeopleSearch close={() => setPeopleOpen(false)}/>}
    {foldersOpen && <FolderManager close={() => setFoldersOpen(false)}/>}
    {encryptionOpen && <EncryptionDialog close={() => setEncryptionOpen(false)}/>}
    {directoryOpen && <RoomDirectory close={() => setDirectoryOpen(false)}/>}
    <CallService/>
    <TransferService/>
    <PollService/>
    <RoomPreviews/>
    {incomingShare}
  </main>;
}
