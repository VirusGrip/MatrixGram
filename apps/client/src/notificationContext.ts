import { useEffect, useLayoutEffect } from 'react';
import { api } from './api';
import { useStore } from './store';

export interface NotificationContext {
  sessionKey: string;
  enabled: boolean;
  preview: boolean;
  sound: boolean;
  reading: string | null;
  muted: string[];
  names: Record<string, string>;
}

const changed = 'matrixgram-notification-change';
let readingRoom: string | null = null;
export function readingVisible() {
  return document.visibilityState === 'visible' && document.hasFocus() && !document.querySelector('dialog[open]');
}
export function notificationViewChanged() {
  window.dispatchEvent(new Event(changed));
}
export function updateNotificationPreference(key: string, value: string) {
  localStorage.setItem(key, value);
  notificationViewChanged();
}
export function useReadingRoom(roomId: string | null) {
  useLayoutEffect(() => {
    readingRoom = roomId;
    notificationViewChanged();
    return () => { readingRoom = null; notificationViewChanged(); };
  }, [roomId]);
}

// Native sync continues while the WebView is suspended. Only send preferences
// and the currently visible chat, never the contents of incoming messages.
export function useNotificationContext() {
  const session = useStore(s => s.session), names = useStore(s => s.contactNames);
  useEffect(() => {
    if (!session) return;
    const sessionKey = `${session.userId}|${session.deviceId}`;
    const prefix = `matrixgram.muted.${sessionKey}.`;
    let active = true;
    let pending = Promise.resolve();
    function send() {
      const context: NotificationContext = {
        sessionKey, names,
        enabled: localStorage.getItem('matrixgram.notifications') !== 'off',
        preview: localStorage.getItem('matrixgram.preview') === 'on',
        sound: localStorage.getItem('matrixgram.sound') !== 'off',
        reading: readingVisible() ? readingRoom : null,
        muted: Object.keys(localStorage).filter(key => key.startsWith(prefix) && localStorage.getItem(key) === 'yes').map(key => key.slice(prefix.length)),
      };
      pending = pending.then(async () => {
        if (active) await api.notificationContext(context);
      }).catch(e => { if (active) useStore.getState().setError(e); });
    }
    send();
    window.addEventListener(changed, send);
    window.addEventListener('focus', send);
    window.addEventListener('blur', send);
    document.addEventListener('visibilitychange', send);
    return () => {
      active = false;
      window.removeEventListener(changed, send);
      window.removeEventListener('focus', send);
      window.removeEventListener('blur', send);
      document.removeEventListener('visibilitychange', send);
    };
  }, [session, names]);

  useEffect(() => {
    if (!session || localStorage.getItem('matrixgram.notifications') === 'off' ||
        localStorage.getItem('matrixgram.notificationPermissionAsked')) return;
    void api.desktop().then(async ({ desktop }) => {
      if (desktop || session !== useStore.getState().session || localStorage.getItem('matrixgram.notificationPermissionAsked')) return;
      localStorage.setItem('matrixgram.notificationPermissionAsked', '1');
      if (!await api.requestNotifications()) throw Error('Разрешите уведомления в настройках Android');
    }).catch(e => { if (session === useStore.getState().session) useStore.getState().setError(e); });
  }, [session]);
}
