import { Router } from 'express';
import { z } from 'zod';
import { db, nowIso, newId } from '../lib/db';
import { normalizeTrigger, invalidate, previewCommand } from '../engine/commands';
import { TELEGRAM_DOC_MAX, TELEGRAM_PHOTO_MAX, WHATSAPP_LIMITS } from '../lib/config';

const router = Router();

const RESPONSE_TYPES = ['text', 'auto', 'image', 'file', 'video', 'audio', 'link', 'template', 'multi'] as const;
const TRIGGER_RE = /^[\p{L}\p{N}_-]{1,32}$/u;

function shape(row: any) {
  return {
    id: row.id,
    botScope: row.bot_scope,
    platform: row.platform,
    trigger: row.trigger,
    description: row.description,
    responseType: row.response_type,
    content: row.content,
    variants: row.variants_json ? JSON.parse(row.variants_json) : [],
    permissions: row.permissions,
    fileId: row.file_id,
    enabled: Boolean(row.enabled),
    priority: row.priority,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function fileCompatibility(userId: string, fileId: string | null, platform: string) {
  if (!fileId) return null;
  const file = (await db.prepare(`SELECT * FROM files WHERE id=? AND user_id=?`).get(fileId, userId)) as any;
  if (!file) return { ok: false, error: 'الملف المحدد غير موجود في حسابك' };

  const telegram =
    file.size <= TELEGRAM_DOC_MAX
      ? file.kind === 'image' && file.size > TELEGRAM_PHOTO_MAX
        ? { ok: true, note: 'سيُرسل كمستند لأن حجم الصورة يتجاوز 10 ميغابايت' }
        : { ok: true, note: '' }
      : { ok: false, note: 'Telegram يحد المستندات المرسلة من بوت إلى 50 ميغابايت' };

  const limit =
    file.kind === 'image'
      ? WHATSAPP_LIMITS.image
      : file.kind === 'video'
        ? WHATSAPP_LIMITS.video
        : file.kind === 'audio'
          ? WHATSAPP_LIMITS.audio
          : WHATSAPP_LIMITS.document;
  const whatsapp =
    file.size <= limit
      ? { ok: true, note: '' }
      : { ok: false, note: `WhatsApp يحد هذا النوع بحوالي ${Math.round(limit / 1024 / 1024)} ميغابايت` };

  const needs = platform === 'telegram' ? telegram : platform === 'whatsapp' ? whatsapp : { ok: telegram.ok && whatsapp.ok, note: '' };
  return { ok: needs.ok, note: needs.note, telegram, whatsapp };
}

function conflict(res: any) {
  return res.status(409).json({ error: 'يوجد أمر بنفس الاسم على نفس النطاق. الأوامر لا تتعارض: غيّر الاسم أو النطاق' });
}

router.get('/', async (req, res) => {
  const userId = (req as any).user.id;
  const filters: string[] = ['user_id=?'];
  const params: any[] = [userId];
  if (req.query.platform && req.query.platform !== 'all') {
    filters.push(`(platform=? OR platform='both')`);
    params.push(String(req.query.platform));
  }
  if (req.query.botId) {
    filters.push(`(bot_scope='*' OR bot_scope=?)`);
    params.push(String(req.query.botId));
  }
  if (req.query.enabled === 'true' || req.query.enabled === 'false') {
    filters.push(`enabled=?`);
    params.push(req.query.enabled === 'true' ? 1 : 0);
  }
  if (req.query.q) {
    filters.push(`(trigger LIKE ? OR description LIKE ? OR content LIKE ?)`);
    const like = `%${String(req.query.q)}%`;
    params.push(like, like, like);
  }
  const rows = await db
    .prepare(`SELECT * FROM commands WHERE ${filters.join(' AND ')} ORDER BY priority DESC, created_at DESC LIMIT 500`)
    .all(...params);
  res.json({ commands: rows.map(shape) });
});

router.post('/', async (req, res) => {
  const userId = (req as any).user.id;
  const parsed = z
    .object({
      trigger: z.string().min(1).max(64),
      description: z.string().max(300).optional().default(''),
      platform: z.enum(['telegram', 'whatsapp', 'both']),
      botScope: z.string().default('*'),
      responseType: z.enum(RESPONSE_TYPES).default('text'),
      content: z.string().max(4000).default(''),
      variants: z
        .array(z.object({ type: z.string().max(20), content: z.string().max(4000) }))
        .max(10)
        .optional(),
      permissions: z.enum(['everyone', 'owner']).default('everyone'),
      fileId: z.string().nullable().optional(),
      enabled: z.boolean().default(true),
      priority: z.number().int().min(0).max(100).default(0),
    })
    .safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'تحقق من بيانات الأمر' });

  const data = parsed.data;
  const trigger = normalizeTrigger(data.trigger);
  if (!TRIGGER_RE.test(trigger)) {
    return res.status(400).json({ error: 'اسم الأمر يقبل الحروف والأرقام والشرطة فقط، بدون مسافات' });
  }
  if (!data.content && !data.fileId && !(data.variants && data.variants.length)) {
    return res.status(400).json({ error: 'أضف محتوى الاستجابة أو ملفاً أو متغيرات' });
  }
  if (data.botScope !== '*') {
    const bot = await db.prepare(`SELECT id FROM bots WHERE id=? AND user_id=?`).get(data.botScope, userId);
    if (!bot) return res.status(400).json({ error: 'البوت المحدد غير موجود في حسابك' });
  }
  const compat = await fileCompatibility(userId, data.fileId ?? null, data.platform);
  if (compat && !compat.ok) return res.status(400).json({ error: compat.error || compat.note });

  const id = newId();
  try {
    await db.prepare(
      `INSERT INTO commands (id,user_id,bot_scope,platform,trigger,description,response_type,content,variants_json,permissions,file_id,enabled,priority,version,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      id,
      userId,
      data.botScope,
      data.platform,
      trigger,
      data.description || '',
      data.responseType,
      data.content,
      data.variants ? JSON.stringify(data.variants) : null,
      data.permissions,
      data.fileId ?? null,
      data.enabled ? 1 : 0,
      data.priority,
      1,
      nowIso(),
      nowIso()
    );
  } catch (error: any) {
    if (String(error?.code || '').includes('SQLITE_CONSTRAINT')) return conflict(res);
    throw error;
  }
  invalidate(userId, data.botScope === '*' ? null : data.botScope);
  const row = await db.prepare(`SELECT * FROM commands WHERE id=? AND user_id=?`).get(id, userId);
  res.status(201).json({ command: shape(row) });
});

router.patch('/:id', async (req, res) => {
  const userId = (req as any).user.id;
  const existing = (await db.prepare(`SELECT * FROM commands WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!existing) return res.status(404).json({ error: 'الأمر غير موجود' });

  const parsed = z
    .object({
      trigger: z.string().min(1).max(64).optional(),
      description: z.string().max(300).optional(),
      platform: z.enum(['telegram', 'whatsapp', 'both']).optional(),
      botScope: z.string().optional(),
      responseType: z.enum(RESPONSE_TYPES).optional(),
      content: z.string().max(4000).optional(),
      variants: z.array(z.object({ type: z.string().max(20), content: z.string().max(4000) })).max(10).nullable().optional(),
      permissions: z.enum(['everyone', 'owner']).optional(),
      fileId: z.string().nullable().optional(),
      enabled: z.boolean().optional(),
      priority: z.number().int().min(0).max(100).optional(),
    })
    .safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'تحقق من بيانات الأمر' });
  const data = parsed.data;

  const next = {
    trigger: data.trigger !== undefined ? normalizeTrigger(data.trigger) : existing.trigger,
    description: data.description !== undefined ? data.description : existing.description,
    platform: data.platform ?? existing.platform,
    bot_scope: data.botScope ?? existing.bot_scope,
    response_type: data.responseType ?? existing.response_type,
    content: data.content !== undefined ? data.content : existing.content,
    variants_json: data.variants !== undefined ? (data.variants ? JSON.stringify(data.variants) : null) : existing.variants_json,
    permissions: data.permissions ?? existing.permissions,
    file_id: data.fileId !== undefined ? data.fileId : existing.file_id,
    enabled: data.enabled !== undefined ? (data.enabled ? 1 : 0) : existing.enabled,
    priority: data.priority !== undefined ? data.priority : existing.priority,
  };

  if (!TRIGGER_RE.test(next.trigger)) {
    return res.status(400).json({ error: 'اسم الأمر يقبل الحروف والأرقام والشرطة فقط، بدون مسافات' });
  }
  if (next.bot_scope !== '*') {
    const bot = await db.prepare(`SELECT id FROM bots WHERE id=? AND user_id=?`).get(next.bot_scope, userId);
    if (!bot) return res.status(400).json({ error: 'البوت المحدد غير موجود في حسابك' });
  }
  const compat = await fileCompatibility(userId, next.file_id ?? null, next.platform);
  if (compat && !compat.ok) return res.status(400).json({ error: compat.error || compat.note });

  try {
    await db.prepare(
      `UPDATE commands SET bot_scope=?,platform=?,trigger=?,description=?,response_type=?,content=?,variants_json=?,permissions=?,file_id=?,enabled=?,priority=?,version=version+1,updated_at=?
       WHERE id=? AND user_id=?`
    ).run(
      next.bot_scope,
      next.platform,
      next.trigger,
      next.description,
      next.response_type,
      next.content,
      next.variants_json,
      next.permissions,
      next.file_id,
      next.enabled,
      next.priority,
      nowIso(),
      existing.id,
      userId
    );
  } catch (error: any) {
    if (String(error?.code || '').includes('SQLITE_CONSTRAINT')) return conflict(res);
    throw error;
  }
  invalidate(userId, null);
  const row = await db.prepare(`SELECT * FROM commands WHERE id=? AND user_id=?`).get(existing.id, userId);
  res.json({ command: shape(row) });
});

router.post('/:id/toggle', async (req, res) => {
  const userId = (req as any).user.id;
  const existing = (await db.prepare(`SELECT * FROM commands WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!existing) return res.status(404).json({ error: 'الأمر غير موجود' });
  const enabled = existing.enabled ? 0 : 1;
  await db.prepare(`UPDATE commands SET enabled=?, version=version+1, updated_at=? WHERE id=? AND user_id=?`).run(enabled, nowIso(), existing.id, userId);
  invalidate(userId, null);
  const row = await db.prepare(`SELECT * FROM commands WHERE id=? AND user_id=?`).get(existing.id, userId);
  res.json({ command: shape(row) });
});

router.post('/:id/preview', async (req, res) => {
  const userId = (req as any).user.id;
  const preview = await previewCommand(userId, req.params.id, req.body || {});
  if (!preview) return res.status(404).json({ error: 'الأمر غير موجود' });
  res.json({ preview });
});

router.delete('/:id', async (req, res) => {
  const userId = (req as any).user.id;
  const existing = (await db.prepare(`SELECT * FROM commands WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!existing) return res.status(404).json({ error: 'الأمر غير موجود' });
  await db.prepare(`DELETE FROM commands WHERE id=? AND user_id=?`).run(existing.id, userId);
  invalidate(userId, null);
  res.json({ ok: true });
});

export default router;
