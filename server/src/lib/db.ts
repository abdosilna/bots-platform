import { DB_PATH, DATABASE_URL } from './config';

/**
 * Database layer with two dialects:
 *  - SQLite (better-sqlite3) when DATABASE_URL is not set, for local runs and tests
 *  - PostgreSQL (pg) when DATABASE_URL is set, for deployment
 *
 * Queries are written once with `?` placeholders; the Postgres driver rewrites
 * them to $1..$n. All access is asynchronous so both engines share one path.
 */

export type Dialect = 'sqlite' | 'postgres';
export const dialect: Dialect = DATABASE_URL ? 'postgres' : 'sqlite';

let sqlite: any = null;
let pool: any = null;

export async function initDb(): Promise<void> {
  if (dialect === 'sqlite') {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const Database = require('better-sqlite3');
    sqlite = new Database(DB_PATH);
    sqlite.pragma('journal_mode = WAL');
    sqlite.pragma('foreign_keys = ON');
    sqlite.pragma('busy_timeout = 5000');
  } else {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Pool } = require('pg');
    pool = new Pool({
      connectionString: DATABASE_URL,
      max: Number(process.env.PG_POOL_MAX || 10),
      ssl: process.env.PG_NO_SSL === '1' ? false : { rejectUnauthorized: false },
    });
    await pool.query('SELECT 1');
  }
  await db.exec(SCHEMA);
  // Additive migrations for databases created before a column existed. Each is
  // idempotent: the error on an existing column is expected and ignored.
  for (const statement of ['ALTER TABLE commands ADD COLUMN actions_json TEXT']) {
    try {
      await db.exec(statement);
    } catch {
      /* column already there */
    }
  }
}

export async function closeDb(): Promise<void> {
  if (pool) await pool.end().catch(() => undefined);
  if (sqlite) sqlite.close();
}

function toPg(sql: string): string {
  let index = 0;
  return sql.replace(/\?/g, () => `$${(index += 1)}`);
}

async function all<T = any>(sql: string, params: any[] = []): Promise<T[]> {
  if (dialect === 'sqlite') {
    return Promise.resolve(sqlite.prepare(sql).all(...params) as T[]);
  }
  const result = await pool.query(toPg(sql), params);
  return result.rows as T[];
}

async function get<T = any>(sql: string, params: any[] = []): Promise<T | undefined> {
  if (dialect === 'sqlite') {
    return Promise.resolve(sqlite.prepare(sql).get(...params) as T | undefined);
  }
  const result = await pool.query(toPg(sql), params);
  return result.rows[0] as T | undefined;
}

async function run(sql: string, params: any[] = []): Promise<{ changes: number }> {
  if (dialect === 'sqlite') {
    const info = sqlite.prepare(sql).run(...params);
    return { changes: info.changes };
  }
  const result = await pool.query(toPg(sql), params);
  return { changes: result.rowCount ?? 0 };
}

async function exec(sql: string): Promise<void> {
  if (dialect === 'sqlite') {
    sqlite.exec(sql);
    return;
  }
  await pool.query(sql);
}

/** Same shape as the previous synchronous API, now promise-based. */
export const db = {
  prepare(sql: string) {
    return {
      get: <T = any>(...params: any[]) => get<T>(sql, params),
      all: <T = any>(...params: any[]) => all<T>(sql, params),
      run: (...params: any[]) => run(sql, params),
    };
  },
  all: <T = any>(sql: string, params: any[] = []) => all<T>(sql, params),
  get: <T = any>(sql: string, params: any[] = []) => get<T>(sql, params),
  run: (sql: string, params: any[] = []) => run(sql, params),
  exec,
};

/** Postgres LIKE is case-sensitive; SQLite LIKE is not. Keep search behaviour
 *  identical across both engines. */
/** True when the error is a unique-constraint violation on either engine. */
export function isUniqueViolation(error: any): boolean {
  const code = String(error?.code || '');
  return code === '23505' || code.includes('SQLITE_CONSTRAINT');
}

export const likeOperator = dialect === 'postgres' ? 'ILIKE' : 'LIKE';

export function nowIso(): string {
  return new Date().toISOString();
}

export function newId(): string {
  return require('crypto').randomUUID();
}

export function addDays(days: number): string {
  return new Date(Date.now() + days * 86400_000).toISOString();
}

/* ------------------------------------------------------------------ logging */

export async function logError(entry: {
  userId?: string | null;
  botId?: string | null;
  platform?: string | null;
  source: string;
  message: string;
  stack?: string | null;
}): Promise<void> {
  try {
    await db.prepare(
      `INSERT INTO error_logs (id,user_id,bot_id,platform,source,message,stack,created_at)
       VALUES (?,?,?,?,?,?,?,?)`
    ).run(newId(), entry.userId ?? null, entry.botId ?? null, entry.platform ?? null, entry.source, entry.message, entry.stack ?? null, nowIso());
  } catch {
    /* never let logging break a request or a bot */
  }
}

export async function logAccess(entry: { userId?: string | null; action: string; ip?: string | null; detail?: string | null }): Promise<void> {
  try {
    await db.prepare(`INSERT INTO access_logs (id,user_id,action,ip,detail,created_at) VALUES (?,?,?,?,?,?)`).run(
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

export async function logConnectionEvent(entry: {
  userId: string;
  botId?: string | null;
  platform: string;
  event: string;
  detail?: string | null;
}): Promise<void> {
  try {
    await db.prepare(
      `INSERT INTO connection_events (id,user_id,bot_id,platform,event,detail,created_at) VALUES (?,?,?,?,?,?,?)`
    ).run(newId(), entry.userId, entry.botId ?? null, entry.platform, entry.event, entry.detail ?? null, nowIso());
  } catch {
    /* ignore */
  }
}

/* ------------------------------------------------------------------- schema */

const SCHEMA_TEMPLATE = `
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
  stored_name TEXT NOT NULL DEFAULT '',
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL,
  sha256 TEXT,
  content __BLOB__,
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
  actions_json TEXT,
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
`;

const SCHEMA = SCHEMA_TEMPLATE.replace('__BLOB__', dialect === 'postgres' ? 'BYTEA' : 'BLOB');
