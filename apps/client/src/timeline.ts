import type { MatrixEvent, Message } from './models';
import {parsePoll,pollStart,pollText} from './polls';

function object(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' ? value as Record<string, unknown> : {};
}
const text = (v: unknown) => typeof v === 'string' ? v : '';

export function mergeEvents(existing: MatrixEvent[], incoming: MatrixEvent[]): MatrixEvent[] {
  const map = new Map<string, MatrixEvent>();
  for (const event of [...existing, ...incoming]) {
    if (!event || typeof event.event_id !== 'string' || !event.event_id || typeof event.type !== 'string'
      || typeof event.sender !== 'string' || !event.sender || typeof event.origin_server_ts !== 'number'
      || !Number.isFinite(event.origin_server_ts) || event.origin_server_ts < 0
      || !event.content || typeof event.content !== 'object' || Array.isArray(event.content)) continue;
    const previous = map.get(event.event_id);
    // A later history page must never restore already redacted content.
    if (previous?.unsigned?.redacted_because && !event.unsigned?.redacted_because) continue;
    if (event.type === 'm.room.encrypted' && previous && (previous.type === 'm.room.message'||pollStart(previous.type)||previous.type.endsWith('poll.response')||previous.type.endsWith('poll.end')) && !event.unsigned?.redacted_because) continue;
    map.set(event.event_id, event);
  }
  return [...map.values()].sort((a, b) => a.origin_server_ts - b.origin_server_ts || a.event_id.localeCompare(b.event_id));
}

export function projectTimeline(events: MatrixEvent[]): Message[] {
  const sorted = mergeEvents([], events);
  const redacted = new Set(sorted.filter(e => e.unsigned?.redacted_because).map(e => e.event_id));
  for (const e of sorted) {
    if (e.type === 'm.room.redaction') {
      const target = e.redacts ?? text(object(e.content).redacts);
      if (target) redacted.add(target);
    }
  }
  const messages = new Map<string, Message>();
  for (const event of sorted) {
    const c = object(event.content);
    const rel = object(c['m.relates_to']);
    if (event.type !== 'm.room.message' && event.type !== 'm.room.encrypted' && !pollStart(event.type)) continue;
    if (rel.rel_type === 'm.replace') continue;
    const encrypted = event.type === 'm.room.encrypted';
    const poll=pollStart(event.type)?parsePoll(c):undefined;
    messages.set(event.event_id, {
      id: event.event_id, sender: event.sender, ts: event.origin_server_ts,
      body: encrypted ? 'Ключ для этого сообщения пока не найден. Подключите ключи сбоку и обновите историю.' : poll?.question||text(c.body)||pollText(c)||(pollStart(event.type)?'Не удалось прочитать опрос':'Неподдерживаемое сообщение'),
      poll,
      encrypted, deleted: redacted.has(event.event_id), edited: false,
      replyTo: text(object(rel['m.in_reply_to']).event_id) || undefined,
      reactions: [],
      threadId:rel.rel_type==='m.thread'?text(rel.event_id):undefined,
      formattedBody: c.format === 'org.matrix.custom.html' ? text(c.formatted_body) : undefined,
      attachment: !redacted.has(event.event_id) && ['m.image','m.video','m.audio','m.file'].includes(text(c.msgtype)) && (c.url || c.file) ? {
        caption: text(c.filename) && text(c.body) !== text(c.filename) ? text(c.body) : undefined,
        kind: text(c.msgtype), name: text(c.filename) || text(c.body) || 'Файл', mime: text(object(c.info).mimetype) || 'application/octet-stream',
        size: typeof object(c.info).size === 'number' ? object(c.info).size as number : undefined,
        duration: typeof object(c.info).duration === 'number' ? object(c.info).duration as number : undefined,
        voice: !!c['org.matrix.msc3245.voice'], source: c.file ? { file: c.file } : { url: c.url },
      } : undefined,
    });
  }
  const reactionUsers = new Map<string, Set<string>>();
  for (const event of sorted) {
    if (redacted.has(event.event_id)) continue;
    const c = object(event.content), rel = object(c['m.relates_to']);
    const target = messages.get(text(rel.event_id));
    if (!target || target.deleted || target.encrypted) continue;
    if(pollStart(event.type)&&target.poll&&rel.rel_type==='m.replace'&&event.sender===target.sender){const replacement=parsePoll(c['m.new_content']);if(replacement){target.poll={...replacement,revision:event.event_id};target.body=replacement.question;target.edited=true;}}
    if (event.type === 'm.room.message' && !target.poll && rel.rel_type === 'm.replace' && event.sender === target.sender) {
      const body = object(c['m.new_content']).body;
      if (typeof body === 'string') { if(target.attachment)target.attachment={...target.attachment,caption:body!==target.attachment.name?body:undefined}; target.body = body; target.edited = true; target.formattedBody = text(object(c['m.new_content']).formatted_body) || undefined; }
    }
    if (event.type === 'm.reaction' && rel.rel_type === 'm.annotation' && typeof rel.key === 'string') {
      const key = `${target.id}\0${rel.key}`;
      const users = reactionUsers.get(key) ?? new Set();
      users.add(event.sender); reactionUsers.set(key, users);
      const existing = target.reactions.find(r => r.key === rel.key);
      if (existing) existing.count = users.size;
      else target.reactions.push({ key: rel.key, count: users.size });
    }
  }
  return [...messages.values()].map(message => message.deleted ? { ...message, body: 'Сообщение удалено', reactions: [], replyTo: undefined, attachment: undefined, poll:undefined, formattedBody: undefined } : message);
}
