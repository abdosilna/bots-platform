import fs from 'fs';
import path from 'path';

// dist-server/lib/config.js -> project root is two levels up
export const ROOT_DIR = path.resolve(__dirname, '..', '..');

export const DATA_DIR = process.env.DATA_DIR
  ? path.resolve(process.env.DATA_DIR)
  : path.join(ROOT_DIR, 'data');

export const FILES_DIR = path.join(DATA_DIR, 'uploads');
export const WA_DIR = path.join(DATA_DIR, 'wa');
export const DB_PATH = process.env.DB_PATH
  ? path.resolve(process.env.DB_PATH)
  : path.join(DATA_DIR, 'platform.db');

export const DATABASE_URL = process.env.DATABASE_URL || '';

export const PORT = Number(process.env.PORT || 4000);
export const HOST = process.env.HOST || '127.0.0.1';

// Telegram Bot API base. Overridable so automated tests can run the real
// runtime code against a local Bot API stand-in.
export const TELEGRAM_API_BASE = (process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');

export const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

export const SESSION_TTL_DAYS = 14;
export const MAX_SESSIONS_PER_USER = 20;

// Runtime mode: 'all' (api + bot runtime in one process), 'web' (api only),
// 'runtime' (bot workers only). Bots keep running when the web process stops.
export const RUNTIME_MODE = (process.env.RUNTIME_MODE || 'all') as 'all' | 'web' | 'runtime';
export const RUNS_API = RUNTIME_MODE !== 'runtime';
export const RUNS_RUNTIME = RUNTIME_MODE !== 'web';

// Local installs need a usable password reset without an SMTP server: the
// reset token is returned in the API response when this is on.
// Off unless explicitly enabled. Returning a reset token in an API response is
// an account-takeover vector, so a deployment that forgets to set this must not
// inherit the local-development behaviour.
export const EXPOSE_RESET_TOKEN = process.env.EXPOSE_RESET_TOKEN === '1';

export const IS_PRODUCTION = process.env.NODE_ENV === 'production';

export const TELEGRAM_MAX_TEXT = 4096;
export const TELEGRAM_PHOTO_MAX = 10 * 1024 * 1024;
export const TELEGRAM_DOC_MAX = 50 * 1024 * 1024;

export const WHATSAPP_LIMITS = {
  image: 5 * 1024 * 1024,
  video: 16 * 1024 * 1024,
  audio: 16 * 1024 * 1024,
  document: 100 * 1024 * 1024,
};

// Uploads are held in memory and then written to the database, so the cap is a
// memory ceiling, not just a policy. Override per deployment.
export const UPLOAD_MAX = Math.max(1, Number(process.env.UPLOAD_MAX_MB || 25)) * 1024 * 1024;
export const USER_STORAGE_QUOTA = Math.max(1, Number(process.env.USER_STORAGE_QUOTA_MB || 200)) * 1024 * 1024;

for (const dir of [DATA_DIR, FILES_DIR, WA_DIR]) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}
