// The only bridge between the web UI and the computer.
const { contextBridge, ipcRenderer } = require('electron');

const EVENTS = ['openMessage', 'share', 'newMail'];

contextBridge.exposeInMainWorld('dexterDesktop', {
  async invoke(method, args) {
    const r = await ipcRenderer.invoke('dexter', method, args);
    if (r.error !== undefined) throw new Error(r.error);
    return r.value;
  },
  on(event, cb) {
    if (!EVENTS.includes(event)) return () => {};
    const listener = (_e, data) => cb(data);
    ipcRenderer.on(`dexter:${event}`, listener);
    return () => ipcRenderer.removeListener(`dexter:${event}`, listener);
  },
  confirm: (message) => ipcRenderer.sendSync('dexter:confirm', message),
  alert: (message) => { ipcRenderer.sendSync('dexter:alert', message); },
});
