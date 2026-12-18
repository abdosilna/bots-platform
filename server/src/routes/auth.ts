import { createRouter } from '../lib/router';
import { z } from 'zod';
import { db, nowIso, newId, logAccess } from '../lib/db';
import {
  attemptLogin,
  clearSessionCookie,
  createSession,
  hashPassword,
  normalizeEmail,
  passwordProblem,
  publicUser,
  rateLimit,
  requireAuth,
  requireCsrf,
  revokeSession,
  setSessionCookie,
  SESSION_COOKIE,
} from '../lib/auth';
import { fingerprint, randomToken, sha256, verifyPassword } from '../lib/crypto';
import { EXPOSE_RESET_TOKEN } from '../lib/config';

const router = createRouter();

function isSecureRequest(req: any): boolean {
  return Boolean(req.secure) || req.get('x-forwarded-proto') === 'https';
}

const emailSchema = z.string().trim().min(5).max(200).email();
const nameSchema = z.string().trim().min(2).max(60);

function badRequest(res: any, message: string) {
  return res.status(400).json({ error: message });
}

router.post('/signup', rateLimit('signup', 30, 60 * 60_000), async (req, res) => {
  const parsed = z
    .object({
      email: emailSchema,
      password: z.string(),
      displayName: nameSchema,
      phone: z.string().trim().max(30).optional().or(z.literal('')),
    })
    .safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, 'تحقق من البيانات: بريد صالح، اسم من حرفين، وكلمة مرور من 8 أحرف');
  const { email, password, displayName, phone } = parsed.data;

  const problem = passwordProblem(password);
  if (problem) return badRequest(res, problem);

  const normalized = normalizeEmail(email);
  const existing = (await db.prepare(`SELECT id FROM users WHERE email=?`).get(normalized)) as any;
  if (existing) return res.status(409).json({ error: 'هذا البريد مسجل بالفعل، سجل الدخول أو استعد كلمة المرور' });

  let phoneFp: string | null = null;
  if (phone) {
    phoneFp = fingerprint(phone);
    const byPhone = (await db.prepare(`SELECT id FROM users WHERE phone_fp=?`).get(phoneFp)) as any;
    if (byPhone) return res.status(409).json({ error: 'يوجد حساب مرتبط بهذا الرقم بالفعل. الحساب واحد لكل مستخدم' });
  }

  const id = newId();
  const timestamp = nowIso();
  await db.prepare(
    `INSERT INTO users (id,email,display_name,password_hash,phone_fp,created_at,updated_at,last_login_at)
     VALUES (?,?,?,?,?,?,?,?)`
  ).run(id, normalized, displayName, hashPassword(password), phoneFp, timestamp, timestamp, timestamp);

  const session = await createSession(id, req.ip ?? null, req.get('user-agent') ?? null);
  setSessionCookie(res, session.token, isSecureRequest(req));
  await logAccess({ userId: id, action: 'signup', ip: req.ip });
  const user = (await db.prepare(`SELECT * FROM users WHERE id=?`).get(id)) as any;
  return res.status(201).json({ user: publicUser(user), csrf: session.csrf });
});

router.post('/login', rateLimit('login', 12, 60_000), async (req, res) => {
  const parsed = z.object({ email: z.string(), password: z.string() }).safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, 'أدخل البريد وكلمة المرور');
  const result = await attemptLogin(parsed.data.email, parsed.data.password);
  if (!result.ok) {
    await logAccess({ action: 'login_failed', ip: req.ip, detail: normalizeEmail(parsed.data.email) });
    return res.status(401).json({ error: result.error });
  }
  const session = await createSession(result.user.id, req.ip ?? null, req.get('user-agent') ?? null);
  setSessionCookie(res, session.token, isSecureRequest(req));
  await logAccess({ userId: result.user.id, action: 'login', ip: req.ip });
  return res.json({ user: publicUser(result.user), csrf: session.csrf });
});

router.post('/logout', requireAuth, requireCsrf, async (req, res) => {
  await revokeSession((req as any).sessionToken);
  clearSessionCookie(res);
  res.json({ ok: true });
});

router.get('/session', async (req, res) => {
  const user = (req as any).user || null;
  const session = (req as any).session || null;
  res.json({ user, csrf: session?.csrf ?? null });
});

router.patch('/profile', requireAuth, requireCsrf, async (req, res) => {
  const parsed = z.object({ displayName: nameSchema }).safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, 'الاسم يجب أن يكون بين حرفين و60 حرفاً');
  await db.prepare(`UPDATE users SET display_name=?, updated_at=? WHERE id=?`).run(parsed.data.displayName, nowIso(), (req as any).user.id);
  const user = (await db.prepare(`SELECT * FROM users WHERE id=?`).get((req as any).user.id)) as any;
  res.json({ user: publicUser(user) });
});

router.post('/password/change', requireAuth, requireCsrf, rateLimit('pwchange', 10, 60 * 60_000), async (req, res) => {
  const parsed = z.object({ currentPassword: z.string(), newPassword: z.string() }).safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, 'أدخل كلمة المرور الحالية والجديدة');
  const problem = passwordProblem(parsed.data.newPassword);
  if (problem) return badRequest(res, problem);
  const row = await db.prepare(`SELECT * FROM users WHERE id=?`).get((req as any).user.id) as any;
  if (!verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    return res.status(403).json({ error: 'كلمة المرور الحالية غير صحيحة' });
  }
  await db.prepare(`UPDATE users SET password_hash=?, updated_at=? WHERE id=?`).run(
    hashPassword(parsed.data.newPassword),
    nowIso(),
    row.id
  );
  // every other session is signed out; this one stays
  await db.prepare(`UPDATE sessions SET revoked_at=? WHERE user_id=? AND id<>?`).run(nowIso(), row.id, (req as any).session.id);
  await logAccess({ userId: row.id, action: 'password_changed', ip: req.ip });
  res.json({ ok: true });
});

router.post('/password/reset/request', rateLimit('reset', 8, 15 * 60_000), async (req, res) => {
  const parsed = z.object({ email: z.string() }).safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, 'أدخل البريد الإلكتروني');
  const email = normalizeEmail(parsed.data.email);
  const user = await db.prepare(`SELECT * FROM users WHERE email=?`).get(email) as any;
  let token: string | undefined;
  if (user) {
    token = randomToken(32);
    await db.prepare(`UPDATE users SET reset_token_hash=?, reset_expires_at=? WHERE id=?`).run(
      sha256(token),
      new Date(Date.now() + 30 * 60_000).toISOString(),
      user.id
    );
    await logAccess({ userId: user.id, action: 'password_reset_requested', ip: req.ip });
  }
  // Same response either way, so the endpoint cannot be used to enumerate accounts.
  res.json({
    ok: true,
    message: 'إذا كان البريد مسجلاً فسيصلك رابط الاستعادة',
    ...(EXPOSE_RESET_TOKEN && token ? { resetToken: token, expiresInMinutes: 30 } : {}),
  });
});

router.post('/password/reset/confirm', rateLimit('resetconfirm', 10, 15 * 60_000), async (req, res) => {
  const parsed = z.object({ token: z.string().min(10), password: z.string() }).safeParse(req.body || {});
  if (!parsed.success) return badRequest(res, 'رمز الاستعادة أو كلمة المرور غير صالح');
  const problem = passwordProblem(parsed.data.password);
  if (problem) return badRequest(res, problem);
  const row = await db
    .prepare(`SELECT * FROM users WHERE reset_token_hash=? AND reset_expires_at > ?`)
    .get(sha256(parsed.data.token), nowIso()) as any;
  if (!row) return res.status(400).json({ error: 'رمز الاستعادة غير صالح أو منتهي الصلاحية' });
  await db.prepare(`UPDATE users SET password_hash=?, reset_token_hash=NULL, reset_expires_at=NULL, failed_attempts=0, locked_until=NULL, updated_at=? WHERE id=?`).run(
    hashPassword(parsed.data.password),
    nowIso(),
    row.id
  );
  await db.prepare(`UPDATE sessions SET revoked_at=? WHERE user_id=? AND revoked_at IS NULL`).run(nowIso(), row.id);
  await logAccess({ userId: row.id, action: 'password_reset_done', ip: req.ip });
  res.json({ ok: true });
});

router.get('/sessions', requireAuth, async (req, res) => {
  const rows = await db
    .prepare(`SELECT id, ip, user_agent, created_at, last_seen_at, expires_at, revoked_at FROM sessions WHERE user_id=? ORDER BY created_at DESC LIMIT 20`)
    .all((req as any).user.id);
  res.json({ sessions: rows, current: (req as any).session.id });
});

router.delete('/sessions/:id', requireAuth, requireCsrf, async (req, res) => {
  await db.prepare(`UPDATE sessions SET revoked_at=? WHERE id=? AND user_id=?`).run(nowIso(), req.params.id, (req as any).user.id);
  res.json({ ok: true });
});

export default router;
export { SESSION_COOKIE };
