import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const LIFETIME = 10 * 60_000;
const MAX_TRIES = 5;

export function createAuth(file, now = Date.now) {
  // A damaged file must stop startup, not silently unpair the phone.
  const tokens = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
  let code = null;
  let office = null;

  return {
    newCode() {
      const value = String(crypto.randomInt(0, 1e8)).padStart(8, '0');
      code = { hash: hash(value), expires: now() + LIFETIME, tries: 0 };
      return value;
    },
    pair(attempt) {
      if (!code || now() > code.expires || code.tries >= MAX_TRIES) return null;
      code.tries++;
      if (hash(String(attempt).replace(/\D/g, '')) !== code.hash) return null;
      code = null;
      const token = crypto.randomBytes(32).toString('base64url');
      tokens.push(hash(token));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(tokens));
      return token;
    },
    /** A key for the office window on this PC. It changes every time Eris starts. */
    officeKey() {
      const key = crypto.randomBytes(32).toString('base64url');
      office = hash(key);
      return key;
    },
    check: (token) => !!token && (tokens.includes(hash(token)) || hash(token) === office),
  };
}
