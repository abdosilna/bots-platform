import crypto from 'crypto';
import Database from 'better-sqlite3';
import { DB_PATH } from './config';

export const db = new Database(DB_PATH);

db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  phone_fp TEXT UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT,
  reset_token_hash TEXT,
  reset_expires_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf_token TEXT NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS bots (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  platform TEXT NOT NULL CHECK (platform IN ('telegram','whatsapp')),
  name TEXT NOT NULL,
  username TEXT,
  external_id TEXT,
  status TEXT NOT NULL DEFAULT 'inactive',
  token_enc TEXT,
  token_hint TEXT,
  owner_chat_id TEXT,
  telegram_offset INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  last_seen_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_bots_user ON bots(user_id, platform);
CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_external ON bots(platform, external_id) WHERE external_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS whatsapp_connections (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  bot_id TEXT NOT NULL UNIQUE REFERENCES bots(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  country_code TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'pairing',
  status TEXT NOT NULL DEFAULT 'connecting',
  pairing_code TEXT,
  pairing_expires_at TEXT,
  qr_data TEXT,
  last_connected_at TEXT,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_user ON whatsapp_connections(user_id);

CREATE TABLE IF NOT EXISTS wa_keys (
  connection_id TEXT NOT NULL,
  type TEXT NOT NULL,
  key_id TEXT NOT NULL,
  value_enc TEXT NOT NULL,
  PRIMARY KEY (connection_id, type, key_id)
);

CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL,
  sha256 TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_files_user ON files(user_id, created_at);

CREATE TABLE IF NOT EXISTS commands (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  bot_scope TEXT NOT NULL DEFAULT '*',
  platform TEXT NOT NULL CHECK (platform IN ('telegram','whatsapp','both')),
  trigger TEXT NOT NULL,
  description TEXT,
  response_type TEXT NOT NULL DEFAULT 'text',
  content TEXT NOT NULL DEFAULT '',
  variants_json TEXT,
  permissions TEXT NOT NULL DEFAULT 'everyone',
  file_id TEXT REFERENCES files(id) ON DELETE SET NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  priority INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_commands_unique ON commands(user_id, bot_scope, platform, trigger);
CREATE INDEX IF NOT EXISTS idx_commands_scope ON commands(user_id, bot_scope, platform, enabled);

CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  bot_id TEXT,
  platform TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in','out')),
  chat_id TEXT NOT NULL,
  sender_name TEXT,
  sender_id TEXT,
  text TEXT,
  status TEXT NOT NULL DEFAULT 'ok',
  error TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_user ON messages(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_bot ON messages(bot_id, created_at);

CREATE TABLE IF NOT EXISTS command_executions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  bot_id TEXT,
  command_id TEXT,
  platform TEXT NOT NULL,
  chat_id TEXT,
  trigger TEXT,
  status TEXT NOT NULL,
  error TEXT,
  latency_ms INTEGER,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exec_user ON command_executions(user_id, created_at);

CREATE TABLE IF NOT EXISTS connection_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  bot_id TEXT,
  platform TEXT NOT NULL,
  event TEXT NOT NULL,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_connevents_user ON connection_events(user_id, created_at);

CREATE TABLE IF NOT EXISTS error_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  bot_id TEXT,
  platform TEXT,
  source TEXT,
  message TEXT NOT NULL,
  stack TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_errors_user ON error_logs(user_id, created_at);

CREATE TABLE IF NOT EXISTS access_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  action TEXT NOT NULL,
  ip TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_access_created ON access_logs(created_at);
`);

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return crypto.randomUUID();
}

export function addDays(days: number): string {
  return new Date(Date.now() + days * 86400_000).toISOString();
}

/** Raw one-row helpers that always take the tenant id from the session. */
export function logError(entry: {
  userId?: string | null;
  botId?: string | null;
  platform?: string | null;
  source: string;
  message: string;
  stack?: string | null;
}): void {
  try {
    db.prepare(
      `INSERT INTO error_logs (id,user_id,bot_id,platform,source,message,stack,created_at)
       VALUES (?,?,?,?,?,?,?,?)`
    ).run(newId(), entry.userId ?? null, entry.botId ?? null, entry.platform ?? null, entry.source, entry.message, entry.stack ?? null, nowIso());
  } catch {
    /* never let logging break a request or a bot */
  }
}

export function logAccess(entry: { userId?: string | null; action: string; ip?: string | null; detail?: string | null }): void {
  try {
    db.prepare(`INSERT INTO access_logs (id,user_id,action,ip,detail,created_at) VALUES (?,?,?,?,?,?)`).run(
      newId(),
      entry.userId ?? null,
      entry.action,
      entry.ip ?? null,
      entry.detail ?? null,
      nowIso()
    );
  } catch {
    /* ignore */
  }
}

export function logConnectionEvent(entry: {
  userId: string;
  botId?: string | null;
  platform: string;
  event: string;
  detail?: string | null;
}): void {
  try {
    db.prepare(
      `INSERT INTO connection_events (id,user_id,bot_id,platform,event,detail,created_at) VALUES (?,?,?,?,?,?,?)`
    ).run(newId(), entry.userId, entry.botId ?? null, entry.platform, entry.event, entry.detail ?? null, nowIso());
  } catch {
    /* ignore */
  }
}
