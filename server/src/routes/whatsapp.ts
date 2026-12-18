import { createRouter } from '../lib/router';
import { z } from 'zod';
import { db, nowIso, newId, logError, logConnectionEvent } from '../lib/db';
import { startWhatsApp, stopWhatsApp, isWhatsAppRunning, whatsappAvailable } from '../runtime/whatsapp';
import { invalidate } from '../engine/commands';
import { visiblePairing } from '../lib/pairingState';

const router = createRouter();
const MAX_WHATSAPP = 5;

async function shape(row: any) {
  const bot = (await db.prepare(`SELECT * FROM bots WHERE id=?`).get(row.bot_id)) as any;
  return {
    id: row.id,
    botId: row.bot_id,
    name: bot?.name ?? '',
    phone: row.phone,
    countryCode: row.country_code,
    method: row.method,
    status: row.status,
    running: isWhatsAppRunning(row.id),
    ...(() => {
      const view = visiblePairing(row);
      return {
        pairingCode: view.pairingCode,
        pairingExpiresAt: view.pairingExpiresAt,
        pairingExpired: view.pairingExpired,
        qrData: view.qrData,
      };
    })(),
    lastConnectedAt: row.last_connected_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

router.get('/status', (_req, res) => {
  res.json({ ...whatsappAvailable(), max: MAX_WHATSAPP });
});

router.get('/connections', async (req, res) => {
  const userId = (req as any).user.id;
  const rows = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE user_id=? ORDER BY created_at DESC`).all(userId)) as any[];
  // shape() is async (it joins the bot name), so the array must be awaited.
  // Without this the response serialises promises and the dashboard receives [{}].
  const connections = await Promise.all(rows.map((row) => shape(row)));
  res.json({ connections, max: MAX_WHATSAPP, runtime: whatsappAvailable() });
});

router.post('/connections', async (req, res) => {
  const userId = (req as any).user.id;
  const parsed = z
    .object({
      countryCode: z.string().trim().min(1).max(5),
      phone: z.string().trim().min(5).max(20),
      method: z.enum(['pairing', 'qr']).default('pairing'),
    })
    .safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'أدخل رقم الهاتف مع مفتاح الدولة' });

  const country = parsed.data.countryCode.replace(/\D/g, '');
  const local = parsed.data.phone.replace(/\D/g, '').replace(/^0+/, '');
  if (country.length < 1 || local.length < 5) return res.status(400).json({ error: 'رقم الهاتف غير صالح' });
  const fullPhone = `${country}${local}`;

  const count = ((await db.prepare(`SELECT COUNT(*) c FROM whatsapp_connections WHERE user_id=?`).get(userId)) as any).c;
  if (count >= MAX_WHATSAPP) return res.status(409).json({ error: `الحد الأقصى ${MAX_WHATSAPP} اتصالات واتساب لكل مستخدم` });

  const duplicate = await db.prepare(`SELECT id FROM whatsapp_connections WHERE user_id=? AND phone=?`).get(userId, fullPhone);
  if (duplicate) return res.status(409).json({ error: 'هذا الرقم مضاف بالفعل في حسابك' });

  if (!whatsappAvailable().available) {
    return res.status(503).json({ error: `مكتبة Baileys غير متوفرة على الخادم: ${whatsappAvailable().error}` });
  }

  const botId = newId();
  const connectionId = newId();
  const name = `واتساب +${fullPhone}`;
  await db.prepare(
    `INSERT INTO bots (id,user_id,platform,name,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`
  ).run(botId, userId, 'whatsapp', name, 'connecting', nowIso(), nowIso());
  await db.prepare(
    `INSERT INTO whatsapp_connections (id,user_id,bot_id,phone,country_code,method,status,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?)`
  ).run(connectionId, userId, botId, fullPhone, country, parsed.data.method, 'connecting', nowIso(), nowIso());

  logConnectionEvent({ userId, botId, platform: 'whatsapp', event: 'added', detail: `+${fullPhone}` });

  try {
    await startWhatsApp(connectionId);
  } catch (error: any) {
    const message = error?.message || String(error);
    await db.prepare(`UPDATE whatsapp_connections SET status='error', last_error=?, updated_at=? WHERE id=?`).run(message, nowIso(), connectionId);
    logError({ userId, botId, platform: 'whatsapp', source: 'wa_create', message, stack: error?.stack });
    const row = await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=?`).get(connectionId);
    return res.status(201).json({ connection: await shape(row), warning: message });
  }

  const row = await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=?`).get(connectionId);
  res.status(201).json({ connection: await shape(row) });
});

router.get('/connections/:id', async (req, res) => {
  const userId = (req as any).user.id;
  const row = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الاتصال غير موجود' });
  res.json({ connection: await shape(row) });
});

router.post('/connections/:id/start', async (req, res) => {
  const userId = (req as any).user.id;
  const row = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الاتصال غير موجود' });
  try {
    // A retry starts from a clean card: the previous code, QR and error belong
    // to the socket that is gone, and showing them is what made a dead code
    // look current.
    await db.prepare(`UPDATE whatsapp_connections SET pairing_code=NULL, pairing_expires_at=NULL, qr_data=NULL, last_error=NULL, status='connecting', updated_at=? WHERE id=?`).run(nowIso(), row.id);
    await startWhatsApp(row.id);
    const fresh = await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=?`).get(row.id);
    res.json({ ok: true, connection: await shape(fresh) });
  } catch (error: any) {
    const message = error?.message || String(error);
    await db.prepare(`UPDATE whatsapp_connections SET status='error', last_error=?, updated_at=? WHERE id=?`).run(message, nowIso(), row.id);
    res.status(400).json({ error: message });
  }
});

router.post('/connections/:id/stop', async (req, res) => {
  const userId = (req as any).user.id;
  const row = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الاتصال غير موجود' });
  await stopWhatsApp(row.id, 'stopped from dashboard');
  const fresh = await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=?`).get(row.id);
  res.json({ ok: true, connection: await shape(fresh) });
});

router.delete('/connections/:id/session', async (req, res) => {
  const userId = (req as any).user.id;
  const row = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الاتصال غير موجود' });
  await stopWhatsApp(row.id, 'session deleted');
  await db.prepare(`DELETE FROM wa_keys WHERE connection_id=?`).run(row.id);
  await db.prepare(`UPDATE whatsapp_connections SET status='disconnected', pairing_code=NULL, qr_data=NULL, updated_at=? WHERE id=?`).run(nowIso(), row.id);
  logConnectionEvent({ userId, botId: row.bot_id, platform: 'whatsapp', event: 'session_deleted' });
  res.json({ ok: true });
});

router.delete('/connections/:id', async (req, res) => {
  const userId = (req as any).user.id;
  const row = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=? AND user_id=?`).get(req.params.id, userId)) as any;
  if (!row) return res.status(404).json({ error: 'الاتصال غير موجود' });
  await stopWhatsApp(row.id, 'deleted');
  await db.prepare(`DELETE FROM wa_keys WHERE connection_id=?`).run(row.id);
  await db.prepare(`DELETE FROM commands WHERE user_id=? AND bot_scope=?`).run(userId, row.bot_id);
  await db.prepare(`DELETE FROM whatsapp_connections WHERE id=? AND user_id=?`).run(row.id, userId);
  await db.prepare(`DELETE FROM bots WHERE id=? AND user_id=?`).run(row.bot_id, userId);
  invalidate(userId, row.bot_id);
  res.json({ ok: true });
});

export default router;
