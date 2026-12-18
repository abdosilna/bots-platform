import { db, nowIso, logError, logConnectionEvent } from '../lib/db';
import { TELEGRAM_API_BASE, TELEGRAM_MAX_TEXT, TELEGRAM_PHOTO_MAX } from '../lib/config';
import { decryptSecret } from '../lib/crypto';
import { handleIncoming, Sender } from '../engine/commands';

/** Thin, real client for the Telegram Bot API. */
export async function telegramApi(token: string, method: string, payload?: any, form?: FormData) {
  const url = `${TELEGRAM_API_BASE}/bot${token}/${method}`;
  const response = await fetch(url, form
    ? { method: 'POST', body: form as any }
    : {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload || {}),
      });
  const data: any = await response.json().catch(() => ({ ok: false, description: 'استجابة غير صالحة من Telegram' }));
  if (!data.ok) {
    throw new Error(data.description || `Telegram API error ${response.status}`);
  }
  return data.result;
}

export async function telegramGetMe(token: string) {
  return telegramApi(token, 'getMe');
}

function chunkText(text: string, size = TELEGRAM_MAX_TEXT): string[] {
  const clean = String(text || '');
  if (clean.length <= size) return [clean];
  const chunks: string[] = [];
  let rest = clean;
  while (rest.length > size) {
    let cut = rest.lastIndexOf('\n', size);
    if (cut < size * 0.5) cut = rest.lastIndexOf(' ', size);
    if (cut < size * 0.5) cut = size;
    chunks.push(rest.slice(0, cut));
    rest = rest.slice(cut).replace(/^\s+/, '');
  }
  if (rest) chunks.push(rest);
  return chunks;
}

interface Worker {
  botId: string;
  userId: string;
  token: string;
  running: boolean;
  controller: AbortController;
  offset: number;
  startedAt: number;
  lastError: string | null;
  updatesHandled: number;
}

const workers = new Map<string, Worker>();

export function isRunning(botId: string): boolean {
  return workers.get(botId)?.running === true;
}

export function runningBots(): Array<{ botId: string; userId: string; startedAt: number; lastError: string | null; updatesHandled: number }> {
  return Array.from(workers.values()).map((w) => ({
    botId: w.botId,
    userId: w.userId,
    startedAt: w.startedAt,
    lastError: w.lastError,
    updatesHandled: w.updatesHandled,
  }));
}

export async function startTelegramBot(botId: string): Promise<{ ok: true; name: string; username: string }> {
  const bot = await db.prepare(`SELECT * FROM bots WHERE id=? AND platform='telegram'`).get(botId) as any;
  if (!bot) throw new Error('البوت غير موجود');
  if (!bot.token_enc) throw new Error('لا يوجد توكن محفوظ لهذا البوت');
  if (workers.has(botId)) {
    return { ok: true, name: bot.name, username: bot.username || '' };
  }

  const token = decryptSecret(bot.token_enc);
  // Verify against Telegram itself before the bot is ever shown as connected.
  const me = await telegramApi(token, 'getMe');
  const name = [me.first_name, me.last_name].filter(Boolean).join(' ') || me.username || 'Telegram bot';

  await db.prepare(
    `UPDATE bots SET name=?, username=?, external_id=?, status='connected', last_error=NULL, last_seen_at=?, updated_at=? WHERE id=? AND user_id=?`
  ).run(name, me.username || null, String(me.id), nowIso(), nowIso(), botId, bot.user_id);

  const worker: Worker = {
    botId,
    userId: bot.user_id,
    token,
    running: true,
    controller: new AbortController(),
    offset: Number(bot.telegram_offset || 0),
    startedAt: Date.now(),
    lastError: null,
    updatesHandled: 0,
  };
  workers.set(botId, worker);
  logConnectionEvent({ userId: bot.user_id, botId, platform: 'telegram', event: 'connected', detail: `@${me.username || me.id}` });
  void pollLoop(worker);
  return { ok: true, name, username: me.username || '' };
}

export async function stopTelegramBot(botId: string, reason = 'stopped by user'): Promise<void> {
  const worker = workers.get(botId);
  if (worker) {
    worker.running = false;
    try {
      worker.controller.abort();
    } catch {
      /* ignore */
    }
    workers.delete(botId);
  }
  const bot = (await db.prepare(`SELECT * FROM bots WHERE id=?`).get(botId)) as any;
  if (bot) {
    await db.prepare(`UPDATE bots SET status='inactive', updated_at=? WHERE id=?`).run(nowIso(), botId);
    await logConnectionEvent({ userId: bot.user_id, botId, platform: 'telegram', event: 'disconnected', detail: reason });
  }
}

async function pollLoop(worker: Worker): Promise<void> {
  while (worker.running) {
    try {
      const updates = await telegramApi(
        worker.token,
        'getUpdates',
        { offset: worker.offset, timeout: 20, allowed_updates: ['message', 'edited_message'] }
      );
      for (const update of updates as any[]) {
        if (!worker.running) break;
        worker.offset = Number(update.update_id) + 1;
        try {
          await handleUpdate(worker, update);
        } catch (error: any) {
          // A single bad update must not stop the polling loop.
          logError({
            userId: worker.userId,
            botId: worker.botId,
            platform: 'telegram',
            source: 'telegram_update',
            message: error?.message || String(error),
            stack: error?.stack,
          });
        }
        worker.updatesHandled += 1;
      }
      if (updates.length > 0) {
        await db.prepare(`UPDATE bots SET telegram_offset=?, last_seen_at=? WHERE id=?`).run(worker.offset, nowIso(), worker.botId);
      }
    } catch (error: any) {
      if (!worker.running) break;
      const message = error?.message || String(error);
      worker.lastError = message;
      await db.prepare(`UPDATE bots SET last_error=?, updated_at=? WHERE id=?`).run(message, nowIso(), worker.botId);
      logError({
        userId: worker.userId,
        botId: worker.botId,
        platform: 'telegram',
        source: 'telegram_poll',
        message,
        stack: error?.stack,
      });
      if (/unauthorized|not found|401/i.test(message)) {
        await db.prepare(`UPDATE bots SET status='error', last_error=? WHERE id=?`).run('التوكن مرفوض من Telegram', worker.botId);
        worker.running = false;
        workers.delete(worker.botId);
        logConnectionEvent({ userId: worker.userId, botId: worker.botId, platform: 'telegram', event: 'error', detail: 'token rejected' });
        break;
      }
      await sleep(3000);
    }
  }
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function telegramSender(worker: Worker): Sender {
  return {
    async sendText(chatId: string, text: string) {
      const chunks = chunkText(text);
      let messageId: string | undefined;
      for (const chunk of chunks) {
        const result: any = await telegramApi(worker.token, 'sendMessage', { chat_id: chatId, text: chunk, disable_web_page_preview: false });
        if (messageId === undefined && result?.message_id !== undefined) messageId = String(result.message_id);
      }
      return { messageId };
    },
    async editText(chatId: string, messageId: string, text: string) {
      await telegramApi(worker.token, 'editMessageText', {
        chat_id: chatId,
        message_id: Number(messageId),
        text: text.slice(0, 4096),
      });
    },
    async sendMedia(chatId: string, file, caption: string) {
      const buffer = file.data;
      const form = new FormData();
      form.append('chat_id', chatId);
      if (caption) form.append('caption', caption.slice(0, 1024));
      let method = 'sendDocument';
      let field = 'document';
      if (file.mime.startsWith('image/') && buffer.length <= TELEGRAM_PHOTO_MAX) {
        method = 'sendPhoto';
        field = 'photo';
      } else if (file.mime.startsWith('video/')) {
        method = 'sendVideo';
        field = 'video';
      } else if (file.mime.startsWith('audio/')) {
        method = 'sendAudio';
        field = 'audio';
      }
      form.append(field, new Blob([buffer], { type: file.mime }), file.name);
      await telegramApi(worker.token, method, undefined, form);
    },
  };
}

async function handleUpdate(worker: Worker, update: any): Promise<void> {
  const message = update.message || update.edited_message;
  if (!message || !message.chat) return;
  const text: string = message.text || message.caption || '';
  const chatId = String(message.chat.id);

  const bot = await db.prepare(`SELECT * FROM bots WHERE id=?`).get(worker.botId) as any;
  if (!bot) return;

  // The bot owner is the Telegram account that first talks to the bot in a
  // private chat, unless one was set explicitly. It gates "owner only" commands.
  let ownerChatId: string | null = bot.owner_chat_id || null;
  if (!ownerChatId && message.from && message.chat.type === 'private') {
    ownerChatId = String(message.from.id);
    await db.prepare(`UPDATE bots SET owner_chat_id=? WHERE id=?`).run(ownerChatId, worker.botId);
  }

  await handleIncoming(
    {
      userId: worker.userId,
      botId: worker.botId,
      platform: 'telegram',
      chatId,
      senderId: message.from ? String(message.from.id) : undefined,
      senderName: message.from
        ? [message.from.first_name, message.from.last_name].filter(Boolean).join(' ')
        : undefined,
      text,
      botName: bot.name,
      botUsername: bot.username || '',
      isOwner: Boolean(ownerChatId && message.from && String(message.from.id) === ownerChatId),
    },
    telegramSender(worker)
  );
}

/** Restart every bot that was connected before the process stopped. */
export async function syncTelegramBots(): Promise<void> {
  const bots = await db.prepare(`SELECT id FROM bots WHERE platform='telegram' AND status='connected'`).all() as any[];
  for (const bot of bots) {
    try {
      await startTelegramBot(bot.id);
    } catch (error: any) {
      logError({
        botId: bot.id,
        platform: 'telegram',
        source: 'telegram_sync',
        message: error?.message || String(error),
      });
      await db.prepare(`UPDATE bots SET status='error', last_error=? WHERE id=?`).run(error?.message || 'failed to start', bot.id);
    }
  }
}

export async function stopAll(): Promise<void> {
  for (const botId of Array.from(workers.keys())) await await stopTelegramBot(botId, 'runtime shutdown');
}
