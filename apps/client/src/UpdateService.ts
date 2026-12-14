import { create } from 'zustand';
import { api } from './api';
export interface UpdateStatus { currentVersion:string; configured:boolean; platform:string; repository:string; available:{version:string;notes:string}|null }
interface Updates { status: UpdateStatus|null; busy:boolean; error:string; message:string; ready:boolean; progress:string; open:boolean }
export const useUpdates = create<Updates>(()=>({status:null,busy:false,error:'',message:'',ready:false,progress:'',open:false}));
let lastAttempt = -Infinity;
const CHECK_TIMEOUT_MS = 25_000;

export async function initializeUpdates() {
  if (useUpdates.getState().status) return;
  const status = await api.updateStatus();
  if (!useUpdates.getState().status) useUpdates.setState({status});
}
async function announceUpdate(status: UpdateStatus) {
  const version = status.available?.version;
  if (!version) return;
  const key = `matrixgram.updateNotice.${status.currentVersion}`;
  try {
    if (localStorage.getItem(key) === version || localStorage.getItem('matrixgram.notifications') === 'off') return;
  } catch { /* The in-app notice remains available. */ }
  try {
    await api.notify('Обновление MatrixGram', `Доступна версия ${version}. Нажмите, чтобы обновить.`, {kind:'updates'});
    localStorage.setItem(key, version);
  } catch { /* Showing a system notification is optional. */ }
}

export async function checkUpdates(automatic = false) {
  const state = useUpdates.getState();
  if (state.busy || state.ready || automatic && Date.now() - lastAttempt < 4*60*60*1000) return;
  lastAttempt = Date.now(); useUpdates.setState({busy:true,error:'',message:''});
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject('Проверка обновлений заняла слишком много времени. Попробуйте ещё раз.'), CHECK_TIMEOUT_MS);
    });
    const status = await Promise.race([api.checkUpdate(), deadline]);
    useUpdates.setState({status,message:!automatic && status.configured && !status.available?'Установлена актуальная версия':''});
    if (automatic) void announceUpdate(status);
  } catch (error) { useUpdates.setState({error:String(error)}); }
  finally {
    clearTimeout(timer);
    useUpdates.setState({busy:false});
  }
}
