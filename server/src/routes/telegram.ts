import { createRouter } from '../lib/router';
import { z } from 'zod';
import { db, nowIso, newId, logError, logConnectionEvent } from '../lib/db';
import { encryptSecret, maskSecret } from '../lib/crypto';
import { telegramGetMe, startTelegramBot, stopTelegramBot, isRunning } from '../runtime/telegram';
import { invalidate } from '../engine/commands';

const router = createRouter();
const MAX_TELEGRAM_BOTS = 10;
const TOKEN_RE = /^\d{5,}:[A-Za-z0-9_-]{30,}$/;

function shape(bot: any) {
  return {
    id: bot.id,
    platform: 'telegram',
    name: bot.name,
    username: bot.username,
    externalId: bot.external_id,
    status: isRunning(bot.id) ? 'connected' : bot.status,
    tokenHint: bot.token_hint,
    ownerChatId: bot.owner_chat_id,
    lastError: bot.last_error,
    lastSeenAt: bot.last_seen_at,
    createdAt: bot.created_at,
    updatedAt: bot.updated_at,
    running: isRunning(bot.id),
  };
}

router.get('/bots', async (req, res) => {
  const userId = (req as any).user.id;
  const rows = (await db.prepare(`SELECT * FROM bots WHERE user_id=? AND platform='telegram' ORDER BY created_at DESC`).all(userId)) as any[];
  res.json({ bots: rows.map(shape), max: MAX_TELEGRAM_BOTS });
});

router.post('/bots', async (req, res) => {
  const userId = (req as any).user.id;
  const parsed = z.object({ token: z.string().trim() }).safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: 'أدخل توكن البوت' });
  const token = parsed.data.token;
  if (!TOKEN_RE.test(token)) {
    return res.status(400).json({ error: 'صيغة التوكن غير صحيحة. يبدو هكذا: 123456789:AA...' });
  }

  const count = ((await db.prepare(`SELECT COUNT(*) c FROM bots WHERE user_id=? AND platform='telegram'`).get(userId)) as any).c;
  if (count >= MAX_TELEGRAM_BOTS) {
    return res.status(409).json({ error: `الحد الأقصى ${MAX_TELEGRAM_BOTS} بوتات لكل مستخدم` });
  }

  // Verified against Telegram itself, not trusted from the browser.
  let me: any;
  try {
    me = await telegramGetMe(token);
  } catch (error: any) {
    const message = error?.message || String(error);
    return res.status(400).json({ error: `Telegram رفض هذا التوكن: ${message}` });
  }

  const externalId = String(me.id);
  const duplicate = await db.prepare(`SELECT id FROM bots WHERE platform='telegram' AND external_id=?`).get(externalId);
  if (duplicate) return res.status(409).json({ error: 'هذا البوت مضاف بالفعل على المنصة' });

  const id = newId();
  const name = [me.first_name, me.last_name].filter(Boolean).join(' ') || me.username || 'Telegram bot';
  await db.prepare(
    `INSERT INTO bots (id,user_id,platform,name,username,external_id,status,token_enc,token_hint,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`
  ).run(id, userId, 'telegram', name, me.username || null, externalId, 'inactive', encryptSecret(token), maskSecret(token), nowIso(), nowIso());

  logConnectionEvent({ userId, botId: id, platform: 'telegram', event: 'added', detail: `@${me.username || me.id}` });
  const row = await db.prepare(`SELECT * FROM bots WHERE id=? AND user_id=?`).get(id, userId);
  res.status(201).json({ bot: shape(row), verified: { name, username: me.username, canJoinGroups: me.can_join_groups } });
});

router.post('/bots/:id/start', async (req, res) => {
  const userId = (req as any).user.id;
  const bot = (await db.prepare(`SELECT * FROM bots WHERE id=? AND user_id=? AND platform='telegram'`).get(req.params.id, userId)) as any;
  if (!bot) return res.status(404).json({ error: 'البوت غير موجود' });
  try {
    const result = await startTelegramBot(bot.id);
    invalidate(userId, bot.id);
    const row = await db.prepare(`SELECT * FROM bots WHERE id=?`).get(bot.id);
    res.json({ ok: true, bot: shape(row), telegram: result });
  } catch (error: any) {
    const message = error?.message || String(error);
    await db.prepare(`UPDATE bots SET status='error', last_error=?, updated_at=? WHERE id=? AND user_id=?`).run(message, nowIso(), bot.id, userId);
    logError({ userId, botId: bot.id, platform: 'telegram', source: 'telegram_start', message, stack: error?.stack });
    res.status(400).json({ error: `تعذر تشغيل البوت: ${message}` });
  }
});

router.post('/bots/:id/stop', async (req, res) => {
  const userId = (req as any).user.id;
  const bot = (await db.prepare(`SELECT * FROM bots WHERE id=? AND user_id=? AND platform='telegram'`).get(req.params.id, userId)) as any;
  if (!bot) return res.status(404).json({ error: 'البوت غير موجود' });
  await stopTelegramBot(bot.id, 'stopped from dashboard');
  const row = await db.prepare(`SELECT * FROM bots WHERE id=?`).get(bot.id);
  res.json({ ok: true, bot: shape(row) });
});

router.post('/bots/:id/test', async (req, res) => {
  const userId = (req as any).user.id;
  const bot = (await db.prepare(`SELECT * FROM bots WHERE id=? AND user_id=? AND platform='telegram'`).get(req.params.id, userId)) as any;
  if (!bot) return res.status(404).json({ error: 'البوت غير موجود' });
  try {
    const { decryptSecret } = require('../lib/crypto');
    const me = await telegramGetMe(decryptSecret(bot.token_enc));
    const name = [me.first_name, me.last_name].filter(Boolean).join(' ') || me.username || bot.name;
    await db.prepare(`UPDATE bots SET name=?, username=?, external_id=?, updated_at=? WHERE id=? AND user_id=?`).run(
      name,
      me.username || null,
      String(me.id),
      nowIso(),
      bot.id,
      userId
    );
    res.json({ ok: true, telegram: { id: me.id, name, username: me.username, isBot: me.is_bot } });
  } catch (error: any) {
    res.status(400).json({ ok: false, error: error?.message || String(error) });
  }
});

router.delete('/bots/:id', async (req, res) => {
  const userId = (req as any).user.id;
  const bot = (await db.prepare(`SELECT * FROM bots WHERE id=? AND user_id=? AND platform='telegram'`).get(req.params.id, userId)) as any;
  if (!bot) return res.status(404).json({ error: 'البوت غير موجود' });
  await stopTelegramBot(bot.id, 'deleted');
  await db.prepare(`DELETE FROM commands WHERE user_id=? AND bot_scope=?`).run(userId, bot.id);
  await db.prepare(`DELETE FROM bots WHERE id=? AND user_id=?`).run(bot.id, userId);
  invalidate(userId, bot.id);
  logConnectionEvent({ userId, botId: bot.id, platform: 'telegram', event: 'deleted' });
  res.json({ ok: true });
});

export default router;
