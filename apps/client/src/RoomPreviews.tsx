import { useEffect, useRef } from 'react';
import { useStore } from './store';
import { cachedTimeline } from './timelineCache';
// Restore protected snapshots before network refresh; never mark a chat as read.
export function RoomPreviews() {
  const session = useStore(s => s.session), encryption = useStore(s => s.encryption), rooms = useStore(s => s.rooms);
  const connection = useStore(s => s.connection);
  const missing = rooms.filter(room => room.membership === 'joined' && room.encryption === 'encrypted' && !room.lastBody);
  const signature = JSON.stringify(missing.map(room => room.id).sort());
  const attempted = useRef(new Set<string>());
  useEffect(() => { attempted.current = new Set(); }, [session, encryption, connection]);
  useEffect(() => {
    if (!session || !encryption.enabled) return;
    let alive = true;
    const queue = missing.filter(room => !attempted.current.has(room.id));
    const refresh: string[] = [];
    let disk = 0, network = 0;
    const current = () => alive && useStore.getState().session === session && useStore.getState().encryption === encryption;
    async function restore() {
      while (current() && disk < queue.length) {
        const {id} = queue[disk++];
        await useStore.getState().hydrate(id);
        if (!current()) return;
        const events = useStore.getState().events[id];
        const latest = events && cachedTimeline(events).at(-1);
        if (!latest || latest.encrypted) refresh.push(id);
        else attempted.current.add(id);
      }
    }
    async function fetchMissing() {
      while (current() && connection === 'online' && network < refresh.length) {
        const id = refresh[network++];
        attempted.current.add(id);
        try { await useStore.getState().load(id); }
        catch { /* Opening the chat offers the normal retry path. */ }
      }
    }
    // Both local workers finish the migration before slow history/key requests.
    void Promise.all([restore(), restore()]).then(() => Promise.all([fetchMissing(), fetchMissing()]));
    return () => { alive = false; };
  // Signature changes only when the relevant set of rooms changes, not on every sync.
  }, [session, encryption, signature, connection]);
  return null;
}
