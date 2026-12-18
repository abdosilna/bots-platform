import { Request, Response, NextFunction } from 'express';
import { db, dialect, nowIso, newId, addDays, logAccess } from './db';
import { hashPassword, verifyPassword, sha256, randomToken } from './crypto';
import { SESSION_TTL_DAYS, MAX_SESSIONS_PER_USER } from './config';

export const SESSION_COOKIE = 'bp_session';
const MAX_FAILED = 8;
const LOCK_MINUTES = 15;

export interface SessionUser {
  id: string;
  email: string;
  display_name: string;
  created_at: string;
  last_login_at: string | null;
}

export function publicUser(row: any): SessionUser {
  return {
    id: row.id,
    email: row.email,
    display_name: row.display_name,
    created_at: row.created_at,
    last_login_at: row.last_login_at ?? null,
  };
}

export async function createSession(userId: string, ip: string | null, userAgent: string | null) {
  const token = randomToken(32);
  const csrf = randomToken(24);
  const expiresAt = addDays(SESSION_TTL_DAYS);
  await db.prepare(
    `INSERT INTO sessions (id,user_id,token_hash,csrf_token,ip,user_agent,created_at,last_seen_at,expires_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(newId(), userId, sha256(token), csrf, ip, userAgent, nowIso(), nowIso(), expiresAt);

  // cap concurrent sessions per user, oldest first
  const limitClause = dialect === 'postgres' ? 'LIMIT 1000 OFFSET ?' : 'LIMIT -1 OFFSET ?';
  const extra = (await db
    .prepare(`SELECT id FROM sessions WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC ${limitClause}`)
    .all(userId, MAX_SESSIONS_PER_USER)) as any[];
  for (const row of extra) {
    await db.prepare(`UPDATE sessions SET revoked_at=? WHERE id=?`).run(nowIso(), row.id);
  }
  return { token, csrf, expiresAt };
}

export async function loadSession(token: string | undefined | null) {
  if (!token) return null;
  const row = (await db
    .prepare(
      `SELECT s.id AS sid, s.csrf_token, s.expires_at, s.revoked_at, s.last_seen_at, u.*
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(sha256(token))) as any;
  if (!row) return null;
  if (row.revoked_at) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) return null;
  // Touch the session at most every five minutes: a write per request is pure
  // load on a managed database.
  const lastSeen = row.last_seen_at ? new Date(row.last_seen_at).getTime() : 0;
  if (Date.now() - lastSeen > 5 * 60_000) {
    await db.prepare(`UPDATE sessions SET last_seen_at=? WHERE id=?`).run(nowIso(), row.sid);
  }
  return { session: { id: row.sid, csrf: row.csrf_token }, user: publicUser(row) };
}

export async function revokeSession(token: string | undefined | null) {
  if (!token) return;
  await db.prepare(`UPDATE sessions SET revoked_at=? WHERE token_hash=?`).run(nowIso(), sha256(token));
}

export function setSessionCookie(res: Response, token: string, secure = false) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: SESSION_TTL_DAYS * 86400_000,
    path: '/',
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
}

/* --------------------------------------------------------------- middleware */

export async function attachSession(req: Request, _res: Response, next: NextFunction) {
  const token = (req as any).cookies?.[SESSION_COOKIE];
  const loaded = await loadSession(token);
  if (loaded) {
    (req as any).user = loaded.user;
    (req as any).session = loaded.session;
    (req as any).sessionToken = token;
  }
  next();
}

export function requireAuth(req: Request, res: Response, next: NextFunction) {
  if (!(req as any).user) return res.status(401).json({ error: 'مطلوب تسجيل الدخول' });
  next();
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function requireCsrf(req: Request, res: Response, next: NextFunction) {
  if (SAFE_METHODS.has(req.method)) return next();
  const session = (req as any).session;
  if (!session) return res.status(401).json({ error: 'مطلوب تسجيل الدخول' });
  const header = req.get('x-csrf-token');
  if (!header || header !== session.csrf) {
    logAccess({ userId: (req as any).user?.id, action: 'csrf_rejected', ip: req.ip, detail: req.path });
    return res.status(403).json({ error: 'رمز الحماية غير صالح، أعد تحميل الصفحة' });
  }
  next();
}

/* ------------------------------------------------------------ rate limiting */

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (bucket.resetAt < now) buckets.delete(key);
}, 60_000).unref();

export function rateLimit(name: string, max: number, windowMs: number) {
  return (req: Request, res: Response, next: NextFunction) => {
    const identity = (req as any).user?.id || req.ip || 'unknown';
    const key = `${name}:${identity}`;
    const now = Date.now();
    const bucket = buckets.get(key);
    if (!bucket || bucket.resetAt < now) {
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > max) {
      logAccess({ userId: (req as any).user?.id, action: 'rate_limited', ip: req.ip, detail: `${req.method} ${req.path}` });
      res.setHeader('Retry-After', Math.ceil((bucket.resetAt - now) / 1000));
      return res.status(429).json({ error: 'طلبات كثيرة جداً، حاول بعد قليل' });
    }
    next();
  };
}

/* ------------------------------------------------------------ login helpers */

export function normalizeEmail(email: string): string {
  return String(email || '').trim().toLowerCase();
}

export function passwordProblem(password: string): string | null {
  if (typeof password !== 'string' || password.length < 8) return 'كلمة المرور يجب أن تكون 8 أحرف على الأقل';
  if (password.length > 200) return 'كلمة المرور طويلة جداً';
  return null;
}

export async function attemptLogin(email: string, password: string) {
  const row = (await db.prepare(`SELECT * FROM users WHERE email=?`).get(normalizeEmail(email))) as any;
  if (!row) return { ok: false as const, error: 'البريد أو كلمة المرور غير صحيحة' };
  if (row.locked_until && new Date(row.locked_until).getTime() > Date.now()) {
    return { ok: false as const, error: 'الحساب مقفل مؤقتاً بعد محاولات فاشلة، حاول بعد 15 دقيقة' };
  }
  if (!verifyPassword(password, row.password_hash)) {
    const failed = (row.failed_attempts || 0) + 1;
    const lock = failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000).toISOString() : null;
    await db.prepare(`UPDATE users SET failed_attempts=?, locked_until=? WHERE id=?`).run(failed, lock, row.id);
    return { ok: false as const, error: 'البريد أو كلمة المرور غير صحيحة' };
  }
  await db.prepare(`UPDATE users SET failed_attempts=0, locked_until=NULL, last_login_at=? WHERE id=?`).run(nowIso(), row.id);
  return { ok: true as const, user: row };
}

export { hashPassword };
