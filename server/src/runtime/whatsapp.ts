import { db, nowIso, logError, logConnectionEvent } from '../lib/db';
import { encryptSecret, decryptSecret } from '../lib/crypto';
import { handleIncoming, Sender } from '../engine/commands';

/**
 * WhatsApp runtime on top of Baileys (multi-device pairing).
 *
 * Every connection gets its own socket and its own auth state. The auth state
 * is kept in the database with every value encrypted (AES-256-GCM), so a paired
 * number survives a restart without pairing again, and a stolen database file
 * does not hand over live WhatsApp sessions.
 */

let baileys: any = null;
let baileysError: string | null = null;
if (process.env.WA_RUNTIME === 'off') {
  baileysError = 'WA_RUNTIME=off (whatsapp runtime disabled for this process)';
} else {
  try {
    // Loaded lazily so the API still boots if the package is missing.
    baileys = require('@whiskeysockets/baileys');
  } catch (error: any) {
    baileysError = error?.message || String(error);
  }
}

export function whatsappAvailable(): { available: boolean; error: string | null } {
  return { available: Boolean(baileys), error: baileysError };
}

interface WaSession {
  connectionId: string;
  userId: string;
  botId: string;
  sock: any;
  stopping: boolean;
  attempts: number;
  startedAt: number;
  lastError: string | null;
}

const sessions = new Map<string, WaSession>();
const reconnectTimers = new Map<string, NodeJS.Timeout>();

function qrToDataUrl(qr: string): Promise<string> {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const QRCode = require('qrcode');
  return QRCode.toDataURL(qr, { margin: 1, width: 320 });
}

async function useDbAuthState(connectionId: string) {
  const { initAuthCreds, BufferJSON } = baileys;

  const read = async (type: string, id: string) => {
    const row = await db
      .prepare(`SELECT value_enc FROM wa_keys WHERE connection_id=? AND type=? AND key_id=?`)
      .get(connectionId, type, id) as any;
    if (!row) return null;
    try {
      return JSON.parse(decryptSecret(row.value_enc), BufferJSON.reviver);
    } catch {
      return null;
    }
  };

  const write = async (type: string, id: string, value: any) => {
    const enc = encryptSecret(JSON.stringify(value, BufferJSON.replacer));
    await db.prepare(
      `INSERT INTO wa_keys (connection_id,type,key_id,value_enc) VALUES (?,?,?,?)
       ON CONFLICT(connection_id,type,key_id) DO UPDATE SET value_enc=excluded.value_enc`
    ).run(connectionId, type, id, enc);
  };

  const remove = async (type: string, id: string) => {
    await db.prepare(`DELETE FROM wa_keys WHERE connection_id=? AND type=? AND key_id=?`).run(connectionId, type, id);
  };

  const creds = (await read('creds', 'main')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type: string, ids: string[]) => {
          const data: Record<string, any> = {};
          for (const id of ids) {
            const value = await read(type, id);
            if (value) data[id] = value;
          }
          return data;
        },
        set: async (data: Record<string, any>) => {
          for (const [type, entries] of Object.entries(data)) {
            for (const [id, value] of Object.entries(entries as Record<string, any>)) {
              if (value === null || value === undefined) await remove(type, id);
              else await write(type, id, value);
            }
          }
        },
      },
    },
    saveCreds: async () => {
      await write('creds', 'main', creds);
    },
  };
}

async function setStatus(connectionId: string, status: string, extra: Record<string, any> = {}) {
  const connection = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=?`).get(connectionId)) as any;
  if (!connection) return;
  const fields: string[] = ['status=?', 'updated_at=?'];
  const values: any[] = [status, nowIso()];
  for (const [key, value] of Object.entries(extra)) {
    fields.push(`${key}=?`);
    values.push(value);
  }
  values.push(connectionId);
  await db.prepare(`UPDATE whatsapp_connections SET ${fields.join(', ')} WHERE id=?`).run(...values);
  const botStatus =
    status === 'connected' ? 'connected' : status === 'awaiting_pairing' || status === 'connecting' ? 'connecting' : status === 'error' ? 'error' : 'disconnected';
  await db.prepare(`UPDATE bots SET status=?, updated_at=? WHERE id=?`).run(botStatus, nowIso(), connection.bot_id);
}

export function isWhatsAppRunning(connectionId: string): boolean {
  return sessions.get(connectionId)?.sock ? true : false;
}

export function runningConnections() {
  return Array.from(sessions.values()).map((session) => ({
    connectionId: session.connectionId,
    userId: session.userId,
    botId: session.botId,
    startedAt: session.startedAt,
    lastError: session.lastError,
  }));
}

export async function startWhatsApp(connectionId: string): Promise<{ ok: true; status: string }> {
  if (!baileys) throw new Error(`مكتبة Baileys غير متوفرة: ${baileysError || 'unknown'}`);
  const connection = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=?`).get(connectionId)) as any;
  if (!connection) throw new Error('الاتصال غير موجود');
  if (sessions.has(connectionId)) return { ok: true, status: connection.status };

  const bot = await db.prepare(`SELECT * FROM bots WHERE id=?`).get(connection.bot_id) as any;
  if (!bot) throw new Error('البوت غير موجود');

  const { makeWASocket, DisconnectReason, fetchLatestBaileysVersion } = baileys;
  const { state, saveCreds } = await useDbAuthState(connectionId);

  let version: any;
  try {
    version = (await fetchLatestBaileysVersion()).version;
  } catch {
    version = undefined;
  }

  const sock = makeWASocket({
    auth: state as any,
    version,
    printQRInTerminal: false,
    syncFullHistory: false,
    markOnlineOnConnect: false,
    browser: ['Bots Platform', 'Chrome', '1.0.0'],
  });

  const session: WaSession = {
    connectionId,
    userId: connection.user_id,
    botId: connection.bot_id,
    sock,
    stopping: false,
    attempts: 0,
    startedAt: Date.now(),
    lastError: null,
  };
  sessions.set(connectionId, session);
  setStatus(connectionId, 'connecting');

  sock.ev.on('creds.update', async () => {
    try {
      await saveCreds();
    } catch (error: any) {
      logError({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', source: 'wa_creds', message: error?.message || String(error) });
    }
  });

  if (connection.method === 'pairing' && !state.creds.registered) {
    // Baileys answers "Connection Closed" when the pairing request races the
    // websocket handshake, which is exactly what a fixed delay does on a slow
    // host. Wait for the socket to be open, then request the code, and retry a
    // couple of times instead of failing the connection on the first attempt.
    let requested = false;
    const waitOpen = async (budgetMs: number) => {
      const until = Date.now() + budgetMs;
      while (Date.now() < until) {
        const ws = (sock as any)?.ws;
        if (ws?.isOpen || ws?.readyState === 1) return true;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
      return false;
    };
    const requestCode = async (attempt: number) => {
      if (requested) return;
      try {
        const digits = String(connection.phone).replace(/\D/g, '');
        const code = await sock.requestPairingCode(digits);
        requested = true;
        await db.prepare(`UPDATE whatsapp_connections SET pairing_code=?, pairing_expires_at=?, status='awaiting_pairing', last_error=NULL, updated_at=? WHERE id=?`).run(
          code,
          new Date(Date.now() + 5 * 60_000).toISOString(),
          nowIso(),
          connectionId
        );
        setStatus(connectionId, 'awaiting_pairing');
        logConnectionEvent({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', event: 'pairing_code', detail: 'code issued' });
      } catch (error: any) {
        const message = error?.message || String(error);
        if (attempt < 3) {
          setTimeout(() => { void requestCode(attempt + 1); }, 4000 * attempt);
          return;
        }
        session.lastError = message;
        await db.prepare(`UPDATE whatsapp_connections SET last_error=?, status='error', updated_at=? WHERE id=?`).run(message, nowIso(), connectionId);
        setStatus(connectionId, 'error');
        logError({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', source: 'wa_pairing', message });
      }
    };
    void (async () => {
      await waitOpen(20000);
      await requestCode(1);
    })();
  }

  sock.ev.on('connection.update', async (update: any) => {
    try {
      if (update.qr) {
        const dataUrl = await qrToDataUrl(update.qr);
        await db.prepare(`UPDATE whatsapp_connections SET qr_data=?, status='awaiting_pairing', updated_at=? WHERE id=?`).run(dataUrl, nowIso(), connectionId);
        setStatus(connectionId, 'awaiting_pairing');
      }
      if (update.connection === 'open') {
        const me = sock.user?.id ? String(sock.user.id).split(':')[0] : connection.phone;
        await db.prepare(
          `UPDATE whatsapp_connections SET status='connected', last_connected_at=?, pairing_code=NULL, qr_data=NULL, last_error=NULL, updated_at=? WHERE id=?`
        ).run(nowIso(), nowIso(), connectionId);
        setStatus(connectionId, 'connected');
        await db.prepare(`UPDATE bots SET external_id=?, status='connected', last_seen_at=?, updated_at=? WHERE id=?`).run(
          me,
          nowIso(),
          nowIso(),
          connection.bot_id
        );
        logConnectionEvent({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', event: 'connected', detail: me });
        session.attempts = 0;
      }
      if (update.connection === 'close') {
        const statusCode = update.lastDisconnect?.error?.output?.statusCode;
        const loggedOut = statusCode === DisconnectReason.loggedOut;
        session.lastError = loggedOut ? 'تم تسجيل الخروج من الجهاز' : `انقطع الاتصال (${statusCode ?? 'unknown'})`;
        await db.prepare(`UPDATE whatsapp_connections SET last_error=?, updated_at=? WHERE id=?`).run(session.lastError, nowIso(), connectionId);
        if (loggedOut) {
          await db.prepare(`DELETE FROM wa_keys WHERE connection_id=?`).run(connectionId);
          setStatus(connectionId, 'disconnected');
          logConnectionEvent({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', event: 'logged_out', detail: 'session removed' });
          sessions.delete(connectionId);
        } else {
          setStatus(connectionId, 'disconnected');
          logConnectionEvent({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', event: 'disconnected', detail: session.lastError });
          scheduleReconnect(connectionId);
        }
      }
    } catch (error: any) {
      logError({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', source: 'wa_connection_update', message: error?.message || String(error), stack: error?.stack });
    }
  });

  sock.ev.on('messages.upsert', async (event: any) => {
    if (event.type !== 'notify') return;
    for (const message of event.messages || []) {
      try {
        if (!message.message || message.key.fromMe) continue;
        const chatId = message.key.remoteJid;
        if (!chatId || chatId === 'status@broadcast') continue;
        const text =
          message.message.conversation ||
          message.message.extendedTextMessage?.text ||
          message.message.imageMessage?.caption ||
          message.message.videoMessage?.caption ||
          '';
        const currentBot = await db.prepare(`SELECT * FROM bots WHERE id=?`).get(connection.bot_id) as any;
        let ownerChat = currentBot?.owner_chat_id || null;
        const senderId = message.key.participant || chatId;
        if (!ownerChat && !chatId.endsWith('@g.us')) {
          ownerChat = senderId;
          await db.prepare(`UPDATE bots SET owner_chat_id=? WHERE id=?`).run(ownerChat, connection.bot_id);
        }
        await handleIncoming(
          {
            userId: connection.user_id,
            botId: connection.bot_id,
            platform: 'whatsapp',
            chatId,
            senderId,
            senderName: message.pushName || undefined,
            text,
            botName: currentBot?.name || 'WhatsApp',
            isOwner: ownerChat ? senderId === ownerChat : false,
          },
          whatsappSender(sock)
        );
      } catch (error: any) {
        logError({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', source: 'wa_message', message: error?.message || String(error), stack: error?.stack });
      }
    }
  });

  return { ok: true, status: 'connecting' };
}

function whatsappSender(sock: any): Sender {
  return {
    async sendText(chatId: string, text: string) {
      await sock.sendMessage(chatId, { text });
    },
    async sendMedia(chatId: string, file, caption: string) {
      const buffer = file.data;
      if (file.mime.startsWith('image/')) {
        await sock.sendMessage(chatId, { image: buffer, caption, mimetype: file.mime });
      } else if (file.mime.startsWith('video/')) {
        await sock.sendMessage(chatId, { video: buffer, caption, mimetype: file.mime });
      } else if (file.mime.startsWith('audio/')) {
        await sock.sendMessage(chatId, { audio: buffer, mimetype: file.mime });
      } else {
        await sock.sendMessage(chatId, { document: buffer, fileName: file.name, mimetype: file.mime, caption });
      }
    },
  };
}

function scheduleReconnect(connectionId: string) {
  if (reconnectTimers.has(connectionId)) return;
  const session = sessions.get(connectionId);
  const attempts = (session?.attempts ?? 0) + 1;
  if (session) {
    session.attempts = attempts;
    session.stopping = true;
    sessions.delete(connectionId);
  }
  const wait = Math.min(60_000, 3000 * attempts);
  const timer = setTimeout(async () => {
    reconnectTimers.delete(connectionId);
    try {
      await startWhatsApp(connectionId);
    } catch (error: any) {
      logError({ userId: session?.userId, botId: session?.botId, platform: 'whatsapp', source: 'wa_reconnect', message: error?.message || String(error) });
    }
  }, wait);
  timer.unref?.();
  reconnectTimers.set(connectionId, timer);
}

export async function stopWhatsApp(connectionId: string, reason = 'stopped by user'): Promise<void> {
  const timer = reconnectTimers.get(connectionId);
  if (timer) {
    clearTimeout(timer);
    reconnectTimers.delete(connectionId);
  }
  const session = sessions.get(connectionId);
  if (session) {
    session.stopping = true;
    try {
      session.sock.end(undefined);
    } catch {
      /* ignore */
    }
    sessions.delete(connectionId);
  }
  const connection = (await db.prepare(`SELECT * FROM whatsapp_connections WHERE id=?`).get(connectionId)) as any;
  if (connection) {
    await db.prepare(`UPDATE whatsapp_connections SET status='disconnected', pairing_code=NULL, qr_data=NULL, updated_at=? WHERE id=?`).run(nowIso(), connectionId);
    await db.prepare(`UPDATE bots SET status='inactive', updated_at=? WHERE id=?`).run(nowIso(), connection.bot_id);
    await logConnectionEvent({ userId: connection.user_id, botId: connection.bot_id, platform: 'whatsapp', event: 'disconnected', detail: reason });
  }
}

/** Reconnect saved sessions after a restart, so a paired number keeps working. */
export async function syncWhatsAppConnections(): Promise<void> {
  if (!baileys) return;
  const rows = (await db
    .prepare(`SELECT id FROM whatsapp_connections WHERE status IN ('connected','connecting','awaiting_pairing','disconnected')`)
    .all()) as any[];
  for (const row of rows) {
    const hasCreds = await db.prepare(`SELECT 1 FROM wa_keys WHERE connection_id=? AND type='creds' LIMIT 1`).get(row.id);
    if (!hasCreds) continue;
    try {
      await startWhatsApp(row.id);
    } catch (error: any) {
      logError({ platform: 'whatsapp', source: 'wa_sync', message: error?.message || String(error) });
    }
  }
}

export async function stopAll(): Promise<void> {
  for (const connectionId of Array.from(sessions.keys())) await stopWhatsApp(connectionId, 'runtime shutdown');
}
