// Password encryption of the config file: PBKDF2-HMAC-SHA256 + AES-256-GCM (tag appended to the ciphertext).
// Must stay compatible with android/.../ConfigVault.java.
const crypto = require('node:crypto');

const ITERATIONS = 600000;
const MAX_ITERATIONS = 5000000;
const key = (passphrase, salt, iterations) => crypto.pbkdf2Sync(Buffer.from(passphrase, 'utf8'), salt, iterations, 32, 'sha256');

function seal(passphrase, payload) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(passphrase, salt, ITERATIONS), iv);
  const data = Buffer.concat([c.update(JSON.stringify(payload), 'utf8'), c.final(), c.getAuthTag()]);
  return JSON.stringify({
    app: 'Dexter Mail', kind: 'config', format: 1, iterations: ITERATIONS,
    salt: salt.toString('base64'), iv: iv.toString('base64'), data: data.toString('base64'),
  });
}

function open(passphrase, text) {
  const f = JSON.parse(text);
  if (f.format !== 1) throw new Error('This config file needs a newer version of Dexter Mail');
  if (!(f.iterations >= 1 && f.iterations <= MAX_ITERATIONS)) throw new Error('Unsupported config file');
  try {
    const data = Buffer.from(f.data, 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key(passphrase, Buffer.from(f.salt, 'base64'), f.iterations), Buffer.from(f.iv, 'base64'), { authTagLength: 16 });
    d.setAuthTag(data.subarray(data.length - 16));
    return JSON.parse(Buffer.concat([d.update(data.subarray(0, data.length - 16)), d.final()]).toString('utf8'));
  } catch {
    throw new Error('Wrong password, or the file is damaged');
  }
}

module.exports = { seal, open };
