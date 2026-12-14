// Accounts (with passwords), AI keys and job state, encrypted on disk with the operating system's key (DPAPI on Windows).
const fs = require('node:fs');
const path = require('node:path');

const EMPTY = () => ({
  accounts: [], kv: {}, sync: { enabled: true, intervalMinutes: 15, realtime: true },
  state: {}, checks: {}, scheduled: [], reminders: {},
});

/** cipher = { encrypt(string) -> Buffer, decrypt(Buffer) -> string } */
function openStore(file, cipher) {
  let data = EMPTY();
  if (fs.existsSync(file)) {
    try {
      data = { ...data, ...JSON.parse(cipher.decrypt(fs.readFileSync(file))) };
    } catch (e) {
      // Never overwrite something we cannot read: keep it for recovery and start empty.
      fs.renameSync(file, `${file}.unreadable-${Date.now()}`);
      console.error('Settings file could not be read:', e.message);
    }
  }
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.tmp`, cipher.encrypt(JSON.stringify(data)));
    fs.renameSync(`${file}.tmp`, file);
  };
  return { data, save };
}

module.exports = { openStore };
