import { useEffect, useState } from 'react';
import { api } from './api';
import { updateNotificationPreference } from './notificationContext';
import { errorText } from './ui';
import { UpdatesPanel } from './UpdatesPanel';
import { MemoryPanel } from './MemoryPanel';
import { WindowsIntegrationPanel } from './WindowsIntegrationPanel';

function NotificationTest() {
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  return <><button className="text-button" disabled={busy} onClick={async () => {
    setBusy(true); setNotice('');
    try {
      if (!await api.requestNotifications()) throw new Error('Разрешите уведомления в настройках системы');
      await api.notify('MatrixGram', 'Тест системных уведомлений MatrixGram.', {kind:'updates'});
      setNotice('Тестовое уведомление передано системе.');
    } catch (error) { setNotice(errorText(error)); }
    finally { setBusy(false); }
  }}>Тестовое уведомление</button>{notice && <p className="muted" role="status">{notice}</p>}</>;
}

export function DesktopPreferences() {
  const [desktop, setDesktop] = useState(false), [autostart, setAutostart] = useState(false), [error, setError] = useState('');
  const [notifications, setNotifications] = useState(localStorage.getItem('matrixgram.notifications') !== 'off');
  const [preview, setPreview] = useState(localStorage.getItem('matrixgram.preview') === 'on');
  const [sound, setSound] = useState(localStorage.getItem('matrixgram.sound') !== 'off');
  const [scale, setScale] = useState(Number(localStorage.getItem('matrixgram.scale')) || 100);
  const [background, setBackground] = useState(localStorage.getItem('matrixgram.background') || 'plain');
  useEffect(() => { void api.desktop().then(value => { setDesktop(value.desktop); setAutostart(value.autostart); }).catch(e => setError(errorText(e))); }, []);
  return <><UpdatesPanel/>{desktop && <><WindowsIntegrationPanel/><MemoryPanel/></>}<div className="settings-section"><h3>Уведомления</h3><NotificationTest/><label className="checkbox"><input type="checkbox" checked={notifications} onChange={async e => { const enabled = e.target.checked; try { if (enabled && !await api.requestNotifications()) throw new Error('Разрешите уведомления в настройках системы'); setNotifications(enabled); updateNotificationPreference('matrixgram.notifications', enabled ? 'on' : 'off'); } catch (e) { setError(errorText(e)); } }}/>Сообщения и приглашения</label><label className="checkbox"><input type="checkbox" checked={preview} onChange={e => { setPreview(e.target.checked); updateNotificationPreference('matrixgram.preview', e.target.checked ? 'on' : 'off'); }}/>Показывать текст в уведомлении</label><label className="checkbox"><input type="checkbox" checked={sound} onChange={e => { setSound(e.target.checked); updateNotificationPreference('matrixgram.sound', e.target.checked ? 'on' : 'off'); }}/>Звуковой сигнал</label><button className="text-button" onClick={async () => { try { if (!await api.requestNotifications()) throw new Error("Разрешите уведомления в настройках системы"); setError("Уведомления разрешены"); } catch (e) { setError(errorText(e)); } }}>Разрешить системные уведомления</button>{desktop && <label className="checkbox"><input type="checkbox" checked={autostart} onChange={async e => { try { const value = await api.desktop(e.target.checked); setAutostart(value.autostart); } catch (e) { setError(errorText(e)); } }}/>Запускать MatrixGram при входе в Windows</label>}{desktop && <button className="text-button" onClick={() => { void api.minimize().catch(e => setError(errorText(e))); }}>Свернуть в трей</button>}{error && <p className="form-error" role="alert">{error}</p>}</div><div className="settings-section"><h3>Размер интерфейса</h3><label>{scale}%<input type="range" min={85} max={125} step={5} value={scale} onChange={e => { const value = Number(e.target.value); setScale(value); localStorage.setItem('matrixgram.scale', String(value)); document.documentElement.style.setProperty('--ui-scale', String(value / 100)); }}/></label><label>Фон переписки<select value={background} onChange={e => { setBackground(e.target.value); localStorage.setItem('matrixgram.background', e.target.value); document.documentElement.dataset.background = e.target.value; }}><option value="plain">Однотонный</option><option value="dots">Точки</option><option value="grid">Сетка</option></select></label></div></>;
}
