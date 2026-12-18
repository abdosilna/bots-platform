import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { DATA_DIR } from './config';

/**
 * Key material for encrypting bot credentials at rest.
 * Comes from SECRETS_KEY (hex) when provided, otherwise a 32-byte key file
 * created on first run with 0600 permissions inside the data directory.
 * It is never written into the repository or the source tree.
 */
function loadKey(): Buffer {
  if (process.env.SECRETS_KEY) {
    const raw = process.env.SECRETS_KEY.trim();
    // 64 hex characters are used as-is; any other non-empty value (for example
    // a host-generated secret) is hashed to 32 bytes, so the platform can
    // generate the value without knowing the format.
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
    if (raw.length < 16) throw new Error('SECRETS_KEY must be at least 16 characters');
    return crypto.createHash('sha256').update(raw).digest();
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'SECRETS_KEY must be set in production: without it the encryption key would be generated on ephemeral disk and every stored bot token and WhatsApp session would become unreadable after a redeploy'
    );
  }
  const keyPath = path.join(DATA_DIR, 'secrets.key');
  if (fs.existsSync(keyPath)) {
    const key = Buffer.from(fs.readFileSync(keyPath, 'utf8').trim(), 'hex');
    if (key.length === 32) return key;
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(keyPath, key.toString('hex'), { mode: 0o600 });
  return key;
}

const KEY = loadKey();

/* ---------------------------------------------------------------- passwords */

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, SCRYPT.keylen, {
    N: SCRYPT.N,
    r: SCRYPT.r,
    p: SCRYPT.p,
    maxmem: 128 * 1024 * 1024,
  });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${derived.toString('base64')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const parts = (stored || '').split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    const derived = crypto.scryptSync(password, salt, expected.length, {
      N,
      r,
      p,
      maxmem: 128 * 1024 * 1024,
    });
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------ secret crypto */

/** AES-256-GCM. Output: base64(iv) . base64(tag) . base64(ciphertext) */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${enc.toString('base64')}`;
}

export function decryptSecret(blob: string): string {
  const [ivB64, tagB64, dataB64] = (blob || '').split('.');
  if (!ivB64 || !tagB64 || !dataB64) throw new Error('malformed secret');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(dataB64, 'base64')), decipher.final()]).toString('utf8');
}

/* ------------------------------------------------------------------ hashing */

export function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

/** Deterministic fingerprint (HMAC) so duplicates can be detected without
 *  storing the raw value, e.g. a phone number used for one account. */
export function fingerprint(value: string): string {
  return crypto.createHmac('sha256', KEY).update(value.trim().toLowerCase()).digest('hex');
}

export function maskSecret(value: string): string {
  if (!value) return '';
  if (value.length <= 8) return '••••';
  return `${value.slice(0, 4)}••••${value.slice(-4)}`;
}
