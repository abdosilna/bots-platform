import { createRouter } from '../lib/router';
import multer from 'multer';
import crypto from 'crypto';
import path from 'path';
import { z } from 'zod';
import { db, nowIso, newId, logError } from '../lib/db';
import { UPLOAD_MAX, USER_STORAGE_QUOTA, TELEGRAM_DOC_MAX, TELEGRAM_PHOTO_MAX, WHATSAPP_LIMITS } from '../lib/config';

const router = createRouter();

const ALLOWED: Record<string, { kind: string; mime: string }> = {
  '.png': { kind: 'image', mime: 'image/png' },
  '.jpg': { kind: 'image', mime: 'image/jpeg' },
  '.jpeg': { kind: 'image', mime: 'image/jpeg' },
  '.webp': { kind: 'image', mime: 'image/webp' },
  '.mp4': { kind: 'video', mime: 'video/mp4' },
  '.mp3': { kind: 'audio', mime: 'audio/mpeg' },
  '.wav': { kind: 'audio', mime: 'audio/wav' },
  '.ogg': { kind: 'audio', mime: 'audio/ogg' },
  '.pdf': { kind: 'document', mime: 'application/pdf' },
  '.txt': { kind: 'document', mime: 'text/plain' },
  '.md': { kind: 'document', mime: 'text/markdown' },
  '.csv': { kind: 'document', mime: 'text/csv' },
  '.json': { kind: 'code', mime: 'application/json' },
  '.js': { kind: 'code', mime: 'text/javascript' },
  '.ts': { kind: 'code', mime: 'text/plain' },
  '.jsx': { kind: 'code', mime: 'text/plain' },
  '.py': { kind: 'code', mime: 'text/x-python' },
  '.html': { kind: 'code', mime: 'text/html' },
  '.css': { kind: 'code', mime: 'text/css' },
};

const BLOCKED_EXT = new Set(['.exe', '.bat', '.cmd', '.sh', '.msi', '.dll', '.php', '.jar', '.apk', '.scr', '.com', '.vbs']);

// Uploads are kept in the database (bytea/BLOB), so no host needs a disk or a
// persistent volume: the database is the only stateful dependency.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: UPLOAD_MAX, files: 1 } });

const FILE_COLUMNS = 'id,user_id,name,mime,size,kind,sha256,created_at';

function shape(row: any) {
  return {
    id: row.id,
    name: row.name,
    mime: row.mime,
    size: row.size,
    kind: row.kind,
    sha256: row.sha256,
    createdAt: row.created_at,
    url: `/api/files/${row.id}/raw`,
    compatibility: {
      telegram: compatibility('telegram', row),
      whatsapp: compatibility('whatsapp', row),
    },
  };
}

function compatibility(platform: 'telegram' | 'whatsapp', file: any) {
  if (platform === 'telegram') {
    if (file.kind === 'image' && file.size > TELEGRAM_PHOTO_MAX) {
      return file.size <= TELEGRAM_DOC_MAX
        ? { ok: true, note: 'أكبر من حد الصور، سيُرسل كمستند' }
        : { ok: false, note: 'يتجاوز 50 ميغابايت' };
    }
    return file.size <= TELEGRAM_DOC_MAX ? { ok: true, note: '' } : { ok: false, note: 'يتجاوز 50 ميغابايت' };
  }
  const limit =
    file.kind === 'image'
      ? WHATSAPP_LIMITS.image
      : file.kind === 'video'
        ? WHATSAPP_LIMITS.video
        : file.kind === 'audio'
          ? WHATSAPP_LIMITS.audio
          : WHATSAPP_LIMITS.document;
  return file.size <= limit
    ? { ok: true, note: '' }
    : { ok: false, note: `يتجاوز حد واتساب (${Math.round(limit / 1024 / 1024)} ميغابايت)` };
}

router.get('/limits', (_req, res) => {
  res.json({
    uploadMaxBytes: UPLOAD_MAX,
    telegram: { photo: TELEGRAM_PHOTO_MAX, document: TELEGRAM_DOC_MAX },
    whatsapp: WHATSAPP_LIMITS,
    accepted: Object.entries(ALLOWED).map(([ext, info]) => ({ ext, kind: info.kind })),
    blocked: Array.from(BLOCKED_EXT),
  });
});

router.get('/', async (req, res) => {
  const userId = (req as any).user.id;
  const rows = (await db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE user_id=? ORDER BY created_at DESC LIMIT 300`).all(userId)) as any[];
  const totalBytes = rows.reduce((sum: number, row: any) => sum + row.size, 0);
  res.json({ files: rows.map(shape), totalBytes });
});

router.post('/', (req, res, next) => {
  // Reject before buffering anything when the client declares an oversized body.
  const declared = Number(req.get('content-length') || 0);
  if (declared > UPLOAD_MAX + 64 * 1024) {
    return res.status(413).json({ error: `حجم الملف يتجاوز الحد الأقصى (${Math.round(UPLOAD_MAX / 1024 / 1024)} ميغابايت)` });
  }
  next();
}, async (req, res) => {
  const userId = (req as any).user.id;
  upload.single('file')(req, res, async (error: any) => {
    if (error) {
      const message = error?.code === 'LIMIT_FILE_SIZE' ? 'حجم الملف يتجاوز الحد الأقصى (100 ميغابايت)' : error?.message || 'فشل رفع الملف';
      return res.status(error?.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: message });
    }
    const file = (req as any).file;
    if (!file) return res.status(400).json({ error: 'لم يصل أي ملف' });

    const ext = path.extname(file.originalname || '').toLowerCase();

    if (BLOCKED_EXT.has(ext)) {
      return res.status(400).json({ error: 'هذا النوع من الملفات محجوب لأسباب أمنية' });
    }
    const allowed = ALLOWED[ext];
    if (!allowed) {
      return res.status(400).json({ error: `نوع غير مدعوم: ${ext || 'بدون امتداد'}. الأنواع المدعومة: ${Object.keys(ALLOWED).join(', ')}` });
    }

    const used = (await db.prepare(`SELECT COALESCE(SUM(size),0) AS total FROM files WHERE user_id=?`).get(userId)) as any;
    if (Number(used?.total || 0) + file.size > USER_STORAGE_QUOTA) {
      return res.status(413).json({
        error: `تجاوزت مساحة التخزين المتاحة (${Math.round(USER_STORAGE_QUOTA / 1024 / 1024)} ميغابايت). احذف ملفات قديمة أو ارفع ملفاً أصغر`,
      });
    }

    let digest = '';
    try {
      digest = crypto.createHash('sha256').update(file.buffer).digest('hex');
    } catch (err: any) {
      await logError({ userId, source: 'file_hash', message: err?.message || String(err) });
    }

    const displayName = path.basename(file.originalname || `file${ext}`).slice(0, 120);
    const id = newId();
    await db.prepare(
      `INSERT INTO files (id,user_id,name,stored_name,mime,size,kind,sha256,content,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`
    ).run(id, userId, displayName, '', allowed.mime, file.size, allowed.kind, digest, file.buffer, nowIso());

    const row = await db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id=? AND user_id=?`).get(id, userId);
    res.status(201).json({ file: shape(row) });
  });
});

router.patch('/:id', async (req, res) => {
  const userId = (req as any).user.id;
  const parsed = z.object({ name: z.string().trim().min(1).max(120) }).safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'اسم الملف غير صالح' });
  const row = (await db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الملف غير موجود' });
  const ext = path.extname(row.name);
  const name = parsed.data.name.includes('.') ? parsed.data.name : `${parsed.data.name}${ext}`;
  await db.prepare(`UPDATE files SET name=? WHERE id=? AND user_id=?`).run(name, row.id, userId);
  const fresh = await db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id=? AND user_id=?`).get(row.id, userId);
  res.json({ file: shape(fresh) });
});

router.delete('/:id', async (req, res) => {
  const userId = (req as any).user.id;
  const row = (await db.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الملف غير موجود' });
  await db.prepare(`UPDATE commands SET file_id=NULL WHERE file_id=? AND user_id=?`).run(row.id, userId);
  await db.prepare(`DELETE FROM files WHERE id=? AND user_id=?`).run(row.id, userId);
  res.json({ ok: true });
});

router.get('/:id/raw', async (req, res) => {
  const userId = (req as any).user.id;
  const row = (await db.prepare(`SELECT ${FILE_COLUMNS}, content FROM files WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الملف غير موجود' });
  if (!row.content) return res.status(410).json({ error: 'محتوى الملف غير متوفر' });

  const inline = ['image/png', 'image/jpeg', 'image/webp', 'video/mp4', 'audio/mpeg', 'audio/wav', 'audio/ogg', 'application/pdf'].includes(row.mime);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
  res.setHeader('Content-Type', row.mime);
  res.setHeader(
    'Content-Disposition',
    `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(row.name)}`
  );
  res.send(Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content));
});

export default router;
