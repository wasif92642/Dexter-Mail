// Electron shell: window, tray, notifications, files and the IPC bridge to backend.cjs.
const { app, BrowserWindow, Menu, Notification, Tray, dialog, ipcMain, nativeImage, nativeTheme, net, protocol, safeStorage, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { createBackend } = require('./backend.cjs');
const { openStore } = require('./store.cjs');

if (process.env.DEXTER_USER_DATA) app.setPath('userData', process.env.DEXTER_USER_DATA); // used by tests

const ORIGIN = 'app://dexter';
const WEB_ROOT = app.isPackaged ? path.join(__dirname, 'web') : path.join(__dirname, '..', 'dist');
const ICON = path.join(__dirname, 'assets', 'icon.png');
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https: http:; "
  + "font-src 'self' data:; connect-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";
// Types that are safe to hand to their default program; anything else is only saved.
const OPENABLE = /\.(pdf|png|jpe?g|gif|webp|bmp|tiff?|heic|txt|csv|log|md|rtf|docx?|xlsx?|pptx?|odt|ods|odp|zip|7z|rar|mp3|wav|m4a|ogg|mp4|mov|mkv|webm|eml|ics|vcf|json|xml)$/i;

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win = null;
let tray = null;
let backend = null;
let quitting = false;
const unread = new Map();
const requests = new Map();
const live = new Set(); // keeps notifications alive until clicked or closed

function show() {
  if (!win) return createWindow();
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function emit(event, data) {
  if (event === 'openMessage') show();
  win?.webContents.send(`dexter:${event}`, data);
}

function openExternal(url) {
  if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
}

/** Removes path tricks, control and direction-changing characters and the trailing dots Windows ignores. */
const safeName = (name) => String(name)
  .replace(/[\u0000-\u001f‎‏‪-‮⁦-⁩]/g, '')
  .replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '').slice(-150) || 'attachment';

/** Marks a file as coming from the internet, so Windows and Office open it cautiously. */
function markDownloaded(file) {
  if (process.platform === 'win32') { try { fs.writeFileSync(`${file}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n'); } catch { /* not NTFS */ } }
}

async function saveAs(name, data) {
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), safeName(name)) });
  if (r.canceled) return null;
  fs.writeFileSync(r.filePath, data);
  return r.filePath;
}

const host = {
  emit,
  notify({ title, body, silent = false, onClick }) {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, silent, icon: ICON });
    live.add(n);
    n.on('click', () => { if (onClick) onClick(); else show(); live.delete(n); });
    n.on('close', () => live.delete(n));
    n.show();
  },
  badge(count, accountId) {
    unread.set(accountId, count);
    const total = [...unread.values()].reduce((a, b) => a + b, 0);
    tray?.setToolTip(total ? `Dexter Mail – ${total} unread` : 'Dexter Mail');
  },
  async saveFile(name, text) {
    if (!(await saveAs(name, text))) throw new Error('Not saved');
  },
  async openAttachment(name, data) {
    const file = safeName(name);
    if (!OPENABLE.test(file)) {
      const saved = await saveAs(file, data);
      if (saved) { markDownloaded(saved); shell.showItemInFolder(saved); }
      return;
    }
    const target = path.join(fs.mkdtempSync(path.join(app.getPath('temp'), 'dexter-')), file);
    fs.writeFileSync(target, data);
    markDownloaded(target);
    const error = await shell.openPath(target);
    if (error) throw new Error(error);
  },
  async openCalendarFile(ics) {
    const target = path.join(fs.mkdtempSync(path.join(app.getPath('temp'), 'dexter-')), 'event.ics');
    fs.writeFileSync(target, ics);
    await shell.openPath(target); // no calendar program installed is fine: the event is also kept in the app
  },
  async openNotificationSettings() {
    if (process.platform === 'win32') await shell.openExternal('ms-settings:notifications');
  },
};

/** Web requests of the UI (AI providers, grammar check, unsubscribe), made here where CORS does not apply. */
async function http({ id, url, method, headers, body }) {
  if (!/^https?:\/\//i.test(url)) throw new Error('Only web addresses are allowed');
  const ctrl = new AbortController();
  const timeout = setTimeout(() => ctrl.abort(), 120000);
  requests.set(id, ctrl);
  try {
    const r = await net.fetch(url, { method, headers, body, signal: ctrl.signal, credentials: 'omit' });
    const text = await r.text();
    return { status: r.status, headers: { 'content-type': r.headers.get('content-type') || 'text/plain' }, body: text };
  } finally {
    clearTimeout(timeout);
    requests.delete(id);
  }
}

const shellMethods = {
  http,
  httpAbort: ({ id }) => requests.get(id)?.abort(),
  setSystemBars({ theme }) { nativeTheme.themeSource = ['light', 'dark'].includes(theme) ? theme : 'system'; },
};

const fromApp = (e) => e.senderFrame?.url.startsWith(`${ORIGIN}/`);

ipcMain.handle('dexter', async (e, method, args) => {
  try {
    if (!fromApp(e)) throw new Error('Not allowed');
    const owner = [shellMethods, backend.api].find((o) => Object.hasOwn(o, method));
    if (!owner) throw new Error(`Not available on the computer: ${method}`);
    return { value: await owner[method](args ?? {}) };
  } catch (err) {
    return { error: err.message || String(err) };
  }
});

function messageBox(e, message, buttons) {
  if (!fromApp(e)) return 1;
  return dialog.showMessageBoxSync(win, { type: 'question', message: String(message), buttons, defaultId: 0, cancelId: buttons.length - 1, noLink: true });
}
ipcMain.on('dexter:confirm', (e, m) => { e.returnValue = messageBox(e, m, ['OK', 'Cancel']) === 0; });
ipcMain.on('dexter:alert', (e, m) => { messageBox(e, m, ['OK']); e.returnValue = true; });

function contextMenu(_e, p) {
  const items = p.dictionarySuggestions.map((s) => ({ label: s, click: () => win.webContents.replaceMisspelling(s) }));
  if (items.length) items.push({ type: 'separator' });
  if (p.isEditable) items.push({ role: 'undo' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' });
  else if (p.selectionText) items.push({ role: 'copy' });
  if (items.length) Menu.buildFromTemplate(items).popup({ window: win });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 420, minHeight: 600, icon: ICON, title: 'Dexter Mail', show: false, autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#0b0f19' : '#f4f6fb',
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  });
  win.webContents.setWindowOpenHandler(({ url }) => { openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(`${ORIGIN}/`)) { e.preventDefault(); openExternal(url); } });
  win.webContents.on('context-menu', contextMenu);
  win.once('ready-to-show', () => win.show());
  // Closing keeps the app in the tray so mail checks, reminders and scheduled sends still happen.
  win.on('close', (e) => { if (!quitting && tray) { e.preventDefault(); win.hide(); } });
  win.on('closed', () => { win = null; });
  win.loadURL(`${ORIGIN}/index.html`);
}

/** A mailto: link given on the command line becomes a new message. */
function handleArgs(argv) {
  const link = argv.find((a) => /^mailto:/i.test(a));
  if (!link) return;
  const url = new URL(link);
  const q = url.searchParams;
  backend.openFromOutside({ to: decodeURIComponent(url.pathname) || q.get('to') || '', cc: q.get('cc') || '', subject: q.get('subject') || '', text: q.get('body') || '' });
}

function createTray() {
  tray = new Tray(nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 }));
  tray.setToolTip('Dexter Mail');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open Dexter Mail', click: show },
    { label: 'Compose', click: () => { show(); emit('openMessage', { screen: 'compose' }); } },
    { label: 'Check mail now', click: () => backend.checkAll() },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
  tray.on('click', show);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', (_e, argv) => { show(); handleArgs(argv); });
  app.on('before-quit', () => { quitting = true; backend?.stop(); });
  app.on('window-all-closed', () => { if (!tray) app.quit(); });

  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('com.dextor.mail.desktop');
    Menu.setApplicationMenu(null);
    if (!safeStorage.isEncryptionAvailable()) {
      dialog.showErrorBox('Dexter Mail', 'This computer cannot store passwords securely (no system keyring), so the app cannot start.');
      return app.quit();
    }
    protocol.handle('app', async (request) => {
      const file = path.normalize(path.join(WEB_ROOT, decodeURIComponent(new URL(request.url).pathname)));
      if (!file.startsWith(WEB_ROOT + path.sep)) return new Response('Not found', { status: 404 });
      const res = await net.fetch(pathToFileURL(file).href);
      const headers = new Headers(res.headers);
      headers.set('Content-Security-Policy', CSP);
      return new Response(res.body, { status: res.status, headers });
    });
    const store = openStore(path.join(app.getPath('userData'), 'dexter.bin'), {
      encrypt: (s) => safeStorage.encryptString(s),
      decrypt: (b) => safeStorage.decryptString(b),
    });
    backend = createBackend(store, host);
    createTray();
    createWindow();
    backend.start();
    handleArgs(process.argv);
  });
}
