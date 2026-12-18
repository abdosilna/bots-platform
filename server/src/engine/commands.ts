import { EventEmitter } from 'events';
import { db, nowIso, newId, logError } from '../lib/db';
import { parseActions, runActions } from './actions';

/**
 * Dynamic command engine.
 *
 * Commands live in the database and are resolved at message time. Every
 * dispatch re-reads a cheap version stamp for the (user, bot) scope, so a
 * command created, edited, disabled or deleted through the API is picked up by
 * the very next incoming message, in this process or another one. No bot
 * restart, ever.
 */

export interface OutgoingFile {
  name: string;
  mime: string;
  size: number;
  data: Buffer;
}

export interface Sender {
  /** Returns the platform message id when the platform exposes one. */
  sendText(chatId: string, text: string): Promise<{ messageId?: string } | void>;
  /** Edit a message this bot already sent. Optional: not every platform has it. */
  editText?(chatId: string, messageId: string, text: string): Promise<void>;
  sendMedia(chatId: string, file: OutgoingFile, caption: string): Promise<void>;
}

export interface IncomingMessage {
  userId: string;
  botId: string;
  platform: 'telegram' | 'whatsapp';
  chatId: string;
  senderId?: string;
  senderName?: string;
  text: string;
  botName?: string;
  botUsername?: string;
  isOwner?: boolean;
}

export interface CommandRow {
  id: string;
  user_id: string;
  bot_scope: string;
  platform: string;
  trigger: string;
  description: string | null;
  response_type: string;
  content: string;
  variants_json: string | null;
  actions_json: string | null;
  permissions: string;
  file_id: string | null;
  enabled: number;
  priority: number;
  version: number;
  created_at: string;
  updated_at: string;
}

interface Snapshot {
  version: string;
  exact: Map<string, CommandRow>;
  autos: CommandRow[];
  roundRobin: Map<string, number>;
}

const cache = new Map<string, Snapshot>();
export const commandBus = new EventEmitter();
commandBus.setMaxListeners(50);

// Arabic diacritics (harakat), Quranic marks and tatweel: typing «مَرْحَبَا» or
// «مــرحبا» should reach the same command as «مرحبا».
const ARABIC_MARKS = /[\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/g;

export function normalizeArabic(value: string): string {
  return String(value || '').replace(ARABIC_MARKS, '');
}

export function normalizeTrigger(trigger: string): string {
  return normalizeArabic(String(trigger || ''))
    .trim()
    .replace(/^[/!]/, '')
    .trim()
    .toLowerCase();
}

async function versionOf(userId: string, botId: string): Promise<string> {
  const row = (await db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(MAX(updated_at),'') AS m,
              COALESCE(SUM(version),0) AS v, COALESCE(SUM(enabled),0) AS e
       FROM commands WHERE user_id=? AND (bot_scope='*' OR bot_scope=?)`
    )
    .get(userId, botId)) as any;
  return `${row.c}:${row.m}:${row.v}:${row.e}`;
}

export function invalidate(userId: string, botId?: string | null) {
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(`${userId}:`) && (!botId || key.startsWith(`${userId}:${botId}:`))) cache.delete(key);
  }
  commandBus.emit('changed', { userId, botId: botId ?? null });
}

export function cacheStats() {
  return { scopes: cache.size };
}

async function snapshot(userId: string, botId: string, platform: string): Promise<Snapshot> {
  const key = `${userId}:${botId}:${platform}`;
  const version = await versionOf(userId, botId);
  const hit = cache.get(key);
  if (hit && hit.version === version) return hit;

  const rows = (await db
    .prepare(
      `SELECT * FROM commands
       WHERE user_id=? AND enabled=1 AND (bot_scope='*' OR bot_scope=?) AND (platform=? OR platform='both')
       ORDER BY priority DESC, length(trigger) DESC`
    )
    .all(userId, botId, platform)) as unknown as CommandRow[];

  const exact = new Map<string, CommandRow>();
  const autos: CommandRow[] = [];
  for (const row of rows) {
    if (row.response_type === 'auto') autos.push(row);
    else exact.set(normalizeTrigger(row.trigger), row);
  }
  const snap: Snapshot = { version, exact, autos, roundRobin: hit?.roundRobin ?? new Map() };
  cache.set(key, snap);
  return snap;
}

export interface ParsedCommand {
  trigger: string;
  /** Present when the message was addressed to a specific bot, e.g. /start@MyBot */
  mention?: string;
}

export function parseTrigger(text: string): ParsedCommand | null {
  const trimmed = String(text || '').trim();
  if (!trimmed.startsWith('/') && !trimmed.startsWith('!')) return null;
  const first = trimmed.slice(1).split(/\s+/)[0];
  if (!first) return null;
  const [name, mention] = first.split('@');
  if (!name) return null;
  return { trigger: normalizeTrigger(name), mention: mention ? mention.trim().toLowerCase() : undefined };
}

export function renderTemplate(template: string, ctx: IncomingMessage, command: CommandRow): string {
  const now = new Date();
  const args = String(ctx.text || '').trim().split(/\s+/).slice(1).join(' ');
  const values: Record<string, string> = {
    name: ctx.senderName || 'صديقنا',
    first_name: (ctx.senderName || 'صديقنا').split(' ')[0],
    chat_id: ctx.chatId,
    sender_id: ctx.senderId || '',
    bot: ctx.botName || '',
    bot_username: ctx.botUsername || '',
    platform: ctx.platform === 'telegram' ? 'Telegram' : 'WhatsApp',
    command: command.trigger,
    args,
    date: now.toISOString().slice(0, 10),
    time: now.toISOString().slice(11, 16),
    year: String(now.getFullYear()),
  };
  return String(template || '').replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, (match, key: string) => {
    const value = values[key.toLowerCase()];
    return value === undefined ? match : value;
  });
}

function pickVariant(command: CommandRow, snap: Snapshot): { type: string; content: string } {
  let variants: any[] = [];
  try {
    variants = JSON.parse(command.variants_json || '[]');
  } catch {
    variants = [];
  }
  if (!Array.isArray(variants) || variants.length === 0) {
    return { type: command.response_type === 'multi' ? 'text' : command.response_type, content: command.content };
  }
  const index = (snap.roundRobin.get(command.id) ?? 0) % variants.length;
  snap.roundRobin.set(command.id, index + 1);
  const picked = variants[index] || {};
  return {
    type: picked.type || (command.response_type === 'multi' ? 'text' : command.response_type),
    content: picked.content ?? command.content,
  };
}

async function loadFile(userId: string, fileId: string | null): Promise<OutgoingFile | null> {
  if (!fileId) return null;
  const row = (await db.prepare(`SELECT id,name,mime,size,content FROM files WHERE id=? AND user_id=?`).get(fileId, userId)) as any;
  if (!row || !row.content) return null;
  const data = Buffer.isBuffer(row.content) ? row.content : Buffer.from(row.content);
  return { name: row.name, mime: row.mime, size: row.size, data };
}

async function recordMessage(entry: {
  userId: string;
  botId: string;
  platform: string;
  direction: 'in' | 'out';
  chatId: string;
  senderName?: string | null;
  senderId?: string | null;
  text: string;
  status?: string;
  error?: string | null;
}) {
  await db.prepare(
    `INSERT INTO messages (id,user_id,bot_id,platform,direction,chat_id,sender_name,sender_id,text,status,error,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`
  ).run(
    newId(),
    entry.userId,
    entry.botId,
    entry.platform,
    entry.direction,
    entry.chatId,
    entry.senderName ?? null,
    entry.senderId ?? null,
    entry.text ?? '',
    entry.status ?? 'ok',
    entry.error ?? null,
    nowIso()
  );
}

export interface HandleResult {
  handled: boolean;
  commandId?: string;
  trigger?: string;
  reason?: string;
}

export async function handleIncoming(ctx: IncomingMessage, sender: Sender): Promise<HandleResult> {
  const started = Date.now();
  await recordMessage({
    userId: ctx.userId,
    botId: ctx.botId,
    platform: ctx.platform,
    direction: 'in',
    chatId: ctx.chatId,
    senderName: ctx.senderName,
    senderId: ctx.senderId,
    text: ctx.text,
  });

  const snap = await snapshot(ctx.userId, ctx.botId, ctx.platform);
  const parsed = parseTrigger(ctx.text);

  // A command addressed to another bot in a group is not ours to answer.
  if (parsed?.mention && ctx.botUsername && parsed.mention !== ctx.botUsername.toLowerCase()) {
    return { handled: false, reason: 'addressed_to_another_bot' };
  }

  let command = parsed ? snap.exact.get(parsed.trigger) : undefined;

  if (!command) {
    const haystack = normalizeArabic(String(ctx.text || '')).toLowerCase();
    command = snap.autos.find((row) => haystack.includes(normalizeTrigger(row.trigger)));
  }

  if (!command) return { handled: false, reason: 'no_command' };

  if (command.permissions === 'owner' && !ctx.isOwner) {
    await db.prepare(
      `INSERT INTO command_executions (id,user_id,bot_id,command_id,platform,chat_id,trigger,status,error,latency_ms,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(newId(), ctx.userId, ctx.botId, command.id, ctx.platform, ctx.chatId, command.trigger, 'denied', 'owner only', Date.now() - started, nowIso());
    return { handled: false, commandId: command.id, trigger: command.trigger, reason: 'permission_denied' };
  }

  // Constrained actions (reply / edit the same reply) run through a fixed
  // whitelist. No user-supplied code is ever evaluated.
  const actions = parseActions((command as any).actions_json);
  if (actions) {
    try {
      const result = await runActions(actions, ctx, sender, started);
      await recordMessage({
        userId: ctx.userId,
        botId: ctx.botId,
        platform: ctx.platform,
        direction: 'out',
        chatId: ctx.chatId,
        text: result.text,
        status: 'ok',
      });
      await db.prepare(
        `INSERT INTO command_executions (id,user_id,bot_id,command_id,platform,chat_id,trigger,status,error,latency_ms,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`
      ).run(newId(), ctx.userId, ctx.botId, command.id, ctx.platform, ctx.chatId, command.trigger, 'success', null, Date.now() - started, nowIso());
      return { handled: true, commandId: command.id, trigger: command.trigger };
    } catch (error: any) {
      logError({ userId: ctx.userId, botId: ctx.botId, platform: ctx.platform, source: 'actions', message: error?.message || String(error) });
      // Fall through to the plain static reply so the bot still answers.
    }
  }

  const variant = pickVariant(command, snap);
  const text = renderTemplate(variant.content || '', ctx, command);
  const file = await loadFile(ctx.userId, command.file_id);

  try {
    if ((variant.type === 'image' || variant.type === 'file' || variant.type === 'video' || variant.type === 'audio') && file) {
      await sender.sendMedia(ctx.chatId, file, text);
    } else if (file && variant.type !== 'text' && variant.type !== 'link' && variant.type !== 'template') {
      await sender.sendMedia(ctx.chatId, file, text);
    } else {
      await sender.sendText(ctx.chatId, text);
    }
    await recordMessage({
      userId: ctx.userId,
      botId: ctx.botId,
      platform: ctx.platform,
      direction: 'out',
      chatId: ctx.chatId,
      text,
      status: 'ok',
    });
    await db.prepare(
      `INSERT INTO command_executions (id,user_id,bot_id,command_id,platform,chat_id,trigger,status,error,latency_ms,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(newId(), ctx.userId, ctx.botId, command.id, ctx.platform, ctx.chatId, command.trigger, 'success', null, Date.now() - started, nowIso());
    return { handled: true, commandId: command.id, trigger: command.trigger };
  } catch (error: any) {
    const message = error?.message || String(error);
    await recordMessage({
      userId: ctx.userId,
      botId: ctx.botId,
      platform: ctx.platform,
      direction: 'out',
      chatId: ctx.chatId,
      text,
      status: 'failed',
      error: message,
    });
    await db.prepare(
      `INSERT INTO command_executions (id,user_id,bot_id,command_id,platform,chat_id,trigger,status,error,latency_ms,created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`
    ).run(newId(), ctx.userId, ctx.botId, command.id, ctx.platform, ctx.chatId, command.trigger, 'failed', message, Date.now() - started, nowIso());
    logError({
      userId: ctx.userId,
      botId: ctx.botId,
      platform: ctx.platform,
      source: 'command_engine',
      message,
      stack: error?.stack ?? null,
    });
    // One failing command never takes down the rest of the engine.
    return { handled: false, commandId: command.id, trigger: command.trigger, reason: 'send_failed' };
  }
}

/** Dry-run used by the API "test command" button: resolves and renders
 *  without touching any platform. */
export async function previewCommand(userId: string, commandId: string, sample?: Partial<IncomingMessage>) {
  const row = (await db.prepare(`SELECT * FROM commands WHERE id=? AND user_id=?`).get(commandId, userId)) as CommandRow | undefined;
  if (!row) return null;
  const ctx: IncomingMessage = {
    userId,
    botId: row.bot_scope === '*' ? 'preview' : row.bot_scope,
    platform: row.platform === 'whatsapp' ? 'whatsapp' : 'telegram',
    chatId: sample?.chatId || 'preview-chat',
    senderId: sample?.senderId || 'preview-user',
    senderName: sample?.senderName || 'أحمد',
    text: sample?.text || `/${row.trigger}`,
    botName: sample?.botName || 'بوت المعاينة',
    botUsername: sample?.botUsername || 'preview_bot',
    isOwner: true,
  };
  const snap = await snapshot(ctx.userId, ctx.botId, ctx.platform);
  const variant = pickVariant(row, snap);
  return {
    trigger: row.trigger,
    type: variant.type,
    text: renderTemplate(variant.content || '', ctx, row),
    hasFile: Boolean(row.file_id),
  };
}
