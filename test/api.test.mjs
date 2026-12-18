import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * End-to-end tests against the real server process and the real database.
 * Telegram is exercised through a local stand-in for the Bot API, so the
 * runtime code path (getMe, getUpdates, command dispatch, sendMessage) runs for
 * real without needing a live bot token.
 */

const ROOT = path.resolve(import.meta.dirname, '..');
const TOKEN_A = '111111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const TOKEN_B = '222222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
let tokenSeq = 700000000;
function uniqueToken() {
  tokenSeq += 1;
  return `${tokenSeq}:${'T'.repeat(35)}`;
}

/* ------------------------------------------------------- fake Telegram API */

const telegram = {
  updates: [],
  nextUpdateId: 1,
  sent: [],
  activeToken: null,
  failText: null,
  server: null,
  port: 0,
};

function pushUpdate(text, chatId = 555001, fromId = 555001, firstName = 'سعاد') {
  const update = {
    update_id: telegram.nextUpdateId++,
    message: {
      message_id: telegram.nextUpdateId,
      from: { id: fromId, first_name: firstName, is_bot: false },
      chat: { id: chatId, type: 'private' },
      date: Math.floor(Date.now() / 1000),
      text,
    },
  };
  telegram.updates.push(update);
  return update;
}

function startFakeTelegram() {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += chunk));
      req.on('end', () => {
        const url = new URL(req.url, 'http://localhost');
        const match = url.pathname.match(/^\/bot([^/]+)\/([A-Za-z]+)$/);
        if (!match) {
          res.writeHead(404).end('not found');
          return;
        }
        const [, token, method] = match;
        const known = /^\d{5,}:[A-Za-z0-9_-]{30,}$/.test(token) && !token.startsWith('999');
        const reply = (payload, status = 200) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(payload));
        };
        if (!known) return reply({ ok: false, description: 'Unauthorized' }, 401);

        if (method === 'getMe') {
          // Only the most recently started bot receives updates, so a bot left
          // polling from an earlier test cannot answer a later test's message.
          telegram.activeToken = token;
          const id = Number(token.split(':')[0]);
          const username = `test_bot_${id}`;
          return reply({ ok: true, result: { id, is_bot: true, first_name: 'بوت الاختبار', username } });
        }
        if (method === 'getUpdates') {
          let payload = {};
          try {
            payload = body ? JSON.parse(body) : {};
          } catch {
            payload = {};
          }
          const offset = Number(payload.offset || 0);
          // Each update is delivered to one bot only. Without this, a bot left
          // polling from an earlier test answers a later test's message.
          if (telegram.activeToken && token !== telegram.activeToken) return reply({ ok: true, result: [] });
          const pending = telegram.updates.filter((update) => update.update_id >= offset);
          return reply({ ok: true, result: pending });
        }
        if (method === 'sendMessage') {
          let payload = {};
          try {
            payload = JSON.parse(body);
          } catch {
            payload = {};
          }
          if (telegram.failText && payload.text === telegram.failText) {
            return reply({ ok: false, description: 'Bad Request: chat not found' }, 400);
          }
          telegram.sent.push({ token, method, chat_id: payload.chat_id, text: payload.text });
          return reply({ ok: true, result: { message_id: telegram.sent.length } });
        }
        if (method === 'editMessageText') {
          let payload = {};
          try {
            payload = JSON.parse(body);
          } catch {
            payload = {};
          }
          telegram.sent.push({ token, method, chat_id: payload.chat_id, message_id: payload.message_id, text: payload.text });
          return reply({ ok: true, result: { message_id: payload.message_id } });
        }
        if (method === 'sendPhoto' || method === 'sendDocument' || method === 'sendVideo' || method === 'sendAudio') {
          telegram.sent.push({ token, method, body: body.slice(0, 200) });
          return reply({ ok: true, result: { message_id: telegram.sent.length } });
        }
        return reply({ ok: true, result: true });
      });
    });
    server.listen(0, '127.0.0.1', () => {
      telegram.server = server;
      telegram.port = server.address().port;
      resolve();
    });
  });
}

/* --------------------------------------------------------------- app server */

let appProcess = null;
let baseUrl = '';
let dataDir = '';
let spawnEnv = null;
let appPort = 0;

function waitForHealth(timeoutMs = 20000) {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const poll = async () => {
      try {
        const response = await fetch(`${baseUrl}/api/health`);
        if (response.ok) return resolve();
      } catch {
        /* not up yet */
      }
      if (Date.now() - started > timeoutMs) return reject(new Error('server did not start'));
      setTimeout(poll, 200);
    };
    poll();
  });
}

before(async () => {
  await startFakeTelegram();
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-platform-test-'));
  const port = 4600 + Math.floor(Math.random() * 200);
  appPort = port;
  baseUrl = `http://127.0.0.1:${port}`;
  spawnEnv = {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dataDir,
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegram.port}`,
      EXPOSE_RESET_TOKEN: '1',
      WA_RUNTIME: 'off',
  };
  appProcess = spawn(process.execPath, [path.join(ROOT, 'dist-server', 'server.js')], {
    env: spawnEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  appProcess.stdout.on('data', (chunk) => process.stdout.write(`[app] ${chunk}`));
  appProcess.stderr.on('data', (chunk) => process.stderr.write(`[app:err] ${chunk}`));
  await waitForHealth();
});

after(async () => {
  if (appProcess) appProcess.kill('SIGKILL');
  if (telegram.server) telegram.server.close();
  if (dataDir) fs.rmSync(dataDir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------- client */

let ipSeq = 10;
function makeClient() {
  let cookie = '';
  let csrf = null;
  ipSeq += 1;
  const clientIp = `203.0.113.${ipSeq}`;
  const call = async (pathname, options = {}) => {
    const headers = { 'x-forwarded-for': clientIp, ...(options.headers || {}) };
    if (cookie) headers.cookie = cookie;
    if (csrf && options.method && options.method !== 'GET') headers['x-csrf-token'] = csrf;
    let body;
    if (options.form) body = options.form;
    else if (options.body !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(options.body);
    }
    const response = await fetch(`${baseUrl}${pathname}`, { method: options.method || 'GET', headers, body });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { raw: text };
    }
    return { status: response.status, data, headers: response.headers };
  };
  const signup = async (email, password = 'StrongPass123', displayName = 'مستخدم', phone) => {
    const result = await call('/api/auth/signup', { method: 'POST', body: { email, password, displayName, phone } });
    if (result.data.csrf) csrf = result.data.csrf;
    return result;
  };
  const login = async (email, password) => {
    const result = await call('/api/auth/login', { method: 'POST', body: { email, password } });
    if (result.data.csrf) csrf = result.data.csrf;
    return result;
  };
  return { call, signup, login, getCsrf: () => csrf, getCookie: () => cookie };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs = 6000, interval = 100) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await predicate();
    if (value) return value;
    await sleep(interval);
  }
  return null;
}

/* -------------------------------------------------------------------- tests */

test('account: signup, session, logout, duplicate prevention', async () => {
  const client = makeClient();
  const signup = await client.signup('owner@example.com', 'StrongPass123', 'صاحب الحساب', '+212600000001');
  assert.equal(signup.status, 201);
  assert.equal(signup.data.user.email, 'owner@example.com');
  assert.ok(signup.data.csrf, 'csrf token issued');

  const session = await client.call('/api/auth/session');
  assert.equal(session.data.user.email, 'owner@example.com');

  const duplicateEmail = await makeClient().signup('owner@example.com');
  assert.equal(duplicateEmail.status, 409);

  const duplicatePhone = await makeClient().signup('other@example.com', 'StrongPass123', 'آخر', '+212600000001');
  assert.equal(duplicatePhone.status, 409);

  const logout = await client.call('/api/auth/logout', { method: 'POST' });
  assert.equal(logout.status, 200);
  const afterLogout = await client.call('/api/auth/session');
  assert.equal(afterLogout.data.user, null);
});

test('auth: wrong password rejected, csrf required for writes, reset works', async () => {
  const client = makeClient();
  await client.signup('reset@example.com', 'StrongPass123');

  const wrong = await makeClient().login('reset@example.com', 'nope');
  assert.equal(wrong.status, 401);

  const noCsrf = await fetch(`${baseUrl}/api/commands`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ trigger: 'x', platform: 'both' }),
  });
  assert.equal(noCsrf.status, 401, 'no session means no write');

  const anonymous = makeClient();
  const request = await anonymous.call('/api/auth/password/reset/request', { method: 'POST', body: { email: 'reset@example.com' } });
  assert.equal(request.status, 200);
  assert.ok(request.data.resetToken, 'local install returns the token');

  const confirm = await anonymous.call('/api/auth/password/reset/confirm', {
    method: 'POST',
    body: { token: request.data.resetToken, password: 'NewStrongPass456' },
  });
  assert.equal(confirm.status, 200);

  const oldPassword = await makeClient().login('reset@example.com', 'StrongPass123');
  assert.equal(oldPassword.status, 401);
  const newPassword = await makeClient().login('reset@example.com', 'NewStrongPass456');
  assert.equal(newPassword.status, 200);
});

test('telegram: token verified against the Bot API, bad token refused', async () => {
  const client = makeClient();
  await client.signup('tg@example.com');

  const bad = await client.call('/api/telegram/bots', { method: 'POST', body: { token: 'this-is-not-a-token' } });
  assert.equal(bad.status, 400, 'malformed token refused before any network call');

  const rejected = await client.call('/api/telegram/bots', {
    method: 'POST',
    body: { token: '999999999:ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ' },
  });
  assert.equal(rejected.status, 400, 'Telegram rejects unknown token');

  const ok = await client.call('/api/telegram/bots', { method: 'POST', body: { token: TOKEN_A } });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.bot.name, 'بوت الاختبار');
  assert.equal(ok.data.bot.username, 'test_bot_111111111');
  assert.ok(!JSON.stringify(ok.data).includes(TOKEN_A), 'raw token never returned to the client');

  const duplicate = await client.call('/api/telegram/bots', { method: 'POST', body: { token: TOKEN_A } });
  assert.equal(duplicate.status, 409);
});

test('dynamic commands: live update, disable, delete without restarting the bot', async () => {
  const client = makeClient();
  await client.signup('runtime@example.com');
  const bot = (await client.call('/api/telegram/bots', { method: 'POST', body: { token: uniqueToken() } })).data.bot;
  const start = await client.call(`/api/telegram/bots/${bot.id}/start`, { method: 'POST' });
  assert.equal(start.status, 200);

  const created = await client.call('/api/commands', {
    method: 'POST',
    body: { trigger: 'start', platform: 'telegram', content: 'مرحباً {{first_name}}، النسخة الأولى', responseType: 'text' },
  });
  assert.equal(created.status, 201);
  const commandId = created.data.command.id;

  telegram.sent.length = 0;
  pushUpdate('/start');
  const firstReply = await waitFor(() => telegram.sent.find((entry) => entry.text && entry.text.includes('النسخة الأولى')));
  assert.ok(firstReply, 'first version answered');
  assert.match(firstReply.text, /سعاد/, 'template variable rendered from the sender name');

  // Edit while the bot is running: no restart anywhere.
  const patched = await client.call(`/api/commands/${commandId}`, { method: 'PATCH', body: { content: 'مرحباً {{first_name}}، النسخة الثانية' } });
  assert.equal(patched.status, 200);
  assert.equal(patched.data.command.version, 2);

  telegram.sent.length = 0;
  pushUpdate('/start');
  const secondReply = await waitFor(() => telegram.sent.find((entry) => entry.text && entry.text.includes('النسخة الثانية')));
  assert.ok(secondReply, 'edited command answered without a restart');

  // Disable: the command must stop answering.
  const toggled = await client.call(`/api/commands/${commandId}/toggle`, { method: 'POST' });
  assert.equal(toggled.data.command.enabled, false);
  telegram.sent.length = 0;
  pushUpdate('/start');
  await sleep(1200);
  assert.equal(telegram.sent.length, 0, 'disabled command stays silent');

  // New command while the same bot keeps running.
  const second = await client.call('/api/commands', {
    method: 'POST',
    body: { trigger: 'help', platform: 'telegram', content: 'الأوامر: /start', responseType: 'text' },
  });
  assert.equal(second.status, 201);
  telegram.sent.length = 0;
  pushUpdate('/help');
  const helpReply = await waitFor(() => telegram.sent.find((entry) => entry.text && entry.text.includes('الأوامر')));
  assert.ok(helpReply, 'newly created command answered immediately');

  // Delete: gone on the next message.
  const removed = await client.call(`/api/commands/${second.data.command.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  telegram.sent.length = 0;
  pushUpdate('/help');
  await sleep(1200);
  assert.equal(telegram.sent.length, 0, 'deleted command stays silent');

  // Execution log is real.
  const executions = await client.call('/api/logs?type=executions');
  assert.ok(executions.data.rows.some((row) => row.trigger === 'start' && row.status === 'success'));
  const messages = await client.call('/api/logs?type=messages');
  assert.ok(messages.data.rows.some((row) => row.direction === 'in' && row.text === '/start'));
  assert.ok(messages.data.rows.some((row) => row.direction === 'out' && row.text.includes('النسخة الثانية')));
});

test('command conflicts and validation are refused by the backend', async () => {
  const client = makeClient();
  await client.signup('conflict@example.com');

  const first = await client.call('/api/commands', { method: 'POST', body: { trigger: 'start', platform: 'telegram', content: 'أ' } });
  assert.equal(first.status, 201);
  const duplicate = await client.call('/api/commands', { method: 'POST', body: { trigger: 'start', platform: 'telegram', content: 'ب' } });
  assert.equal(duplicate.status, 409);

  const invalid = await client.call('/api/commands', { method: 'POST', body: { trigger: 'has space', platform: 'telegram', content: 'أ' } });
  assert.equal(invalid.status, 400);

  const empty = await client.call('/api/commands', { method: 'POST', body: { trigger: 'empty', platform: 'telegram' } });
  assert.equal(empty.status, 400);

  const preview = await client.call(`/api/commands/${first.data.command.id}/preview`, { method: 'POST', body: { senderName: 'ياسين' } });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.preview.text, 'أ');
});

test('failing command is logged and does not break the engine', async () => {
  const client = makeClient();
  await client.signup('errors@example.com');
  const bot = (await client.call('/api/telegram/bots', { method: 'POST', body: { token: uniqueToken() } })).data.bot;
  await client.call(`/api/telegram/bots/${bot.id}/start`, { method: 'POST' });

  await client.call('/api/commands', { method: 'POST', body: { trigger: 'boom', platform: 'telegram', content: 'BROKEN-SEND' } });
  await client.call('/api/commands', { method: 'POST', body: { trigger: 'fine', platform: 'telegram', content: 'يعمل بشكل سليم' } });

  telegram.failText = 'BROKEN-SEND';
  telegram.sent.length = 0;
  pushUpdate('/boom');
  await sleep(1200);
  const failures = await client.call('/api/logs?type=executions&status=failed');
  assert.ok(failures.data.rows.some((row) => row.trigger === 'boom'), 'failure recorded');

  pushUpdate('/fine');
  const stillWorks = await waitFor(() => telegram.sent.find((entry) => entry.text && entry.text.includes('يعمل بشكل سليم')));
  assert.ok(stillWorks, 'next command still answers');
  telegram.failText = null;

  const errors = await client.call('/api/logs?type=errors');
  assert.ok(errors.data.rows.some((row) => String(row.message).includes('chat not found')));
});

test('tenant isolation: no user can read or touch another user data', async () => {
  const alice = makeClient();
  await alice.signup('alice@example.com');
  const bob = makeClient();
  await bob.signup('bob@example.com');

  const aliceBot = (await alice.call('/api/telegram/bots', { method: 'POST', body: { token: TOKEN_B } })).data.bot;
  const aliceCommand = (await alice.call('/api/commands', { method: 'POST', body: { trigger: 'secret', platform: 'telegram', content: 'سري' } })).data.command;

  const form = new FormData();
  form.append('file', new Blob([Buffer.from('hello')], { type: 'text/plain' }), 'note.txt');
  const aliceFile = (await alice.call('/api/files', { method: 'POST', form })).data.file;

  const bobBots = await bob.call('/api/telegram/bots');
  assert.equal(bobBots.data.bots.length, 0, 'bob sees no bots');

  const bobCommands = await bob.call('/api/commands');
  assert.equal(bobCommands.data.commands.length, 0, 'bob sees no commands');

  const bobFiles = await bob.call('/api/files');
  assert.equal(bobFiles.data.files.length, 0, 'bob sees no files');

  assert.equal((await bob.call(`/api/telegram/bots/${aliceBot.id}/start`, { method: 'POST' })).status, 404);
  assert.equal((await bob.call(`/api/telegram/bots/${aliceBot.id}/stop`, { method: 'POST' })).status, 404);
  assert.equal((await bob.call(`/api/telegram/bots/${aliceBot.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await bob.call(`/api/commands/${aliceCommand.id}`, { method: 'PATCH', body: { content: 'مسروق' } })).status, 404);
  assert.equal((await bob.call(`/api/commands/${aliceCommand.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await bob.call(`/api/files/${aliceFile.id}/raw`)).status, 404);
  assert.equal((await bob.call(`/api/files/${aliceFile.id}`, { method: 'DELETE' })).status, 404);

  const bobStats = await bob.call('/api/dashboard');
  assert.equal(bobStats.data.bots.total, 0);
  assert.equal(bobStats.data.files.total, 0);

  const aliceCommands = await alice.call('/api/commands');
  assert.equal(aliceCommands.data.commands[0].content, 'سري', 'alice data untouched');
});

test('files: type checks, size metadata, rename and delete', async () => {
  const client = makeClient();
  await client.signup('files@example.com');

  const png = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c6360000002000154a24f6f0000000049454e44ae426082',
    'hex'
  );
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), 'pixel.png');
  const upload = await client.call('/api/files', { method: 'POST', form });
  assert.equal(upload.status, 201);
  assert.equal(upload.data.file.kind, 'image');
  assert.equal(upload.data.file.compatibility.telegram.ok, true);
  assert.equal(upload.data.file.compatibility.whatsapp.ok, true);

  const blockedForm = new FormData();
  blockedForm.append('file', new Blob([Buffer.from('MZ')], { type: 'application/octet-stream' }), 'virus.exe');
  const blocked = await client.call('/api/files', { method: 'POST', form: blockedForm });
  assert.equal(blocked.status, 400);

  const codeForm = new FormData();
  codeForm.append('file', new Blob([Buffer.from('print(1)')], { type: 'text/x-python' }), 'script.py');
  const codeUpload = await client.call('/api/files', { method: 'POST', form: codeForm });
  assert.equal(codeUpload.status, 201);
  assert.equal(codeUpload.data.file.kind, 'code');

  const renamed = await client.call(`/api/files/${upload.data.file.id}`, { method: 'PATCH', body: { name: 'نقطة.png' } });
  assert.equal(renamed.data.file.name, 'نقطة.png');

  const raw = await fetch(`${baseUrl}/api/files/${upload.data.file.id}/raw`, { headers: { cookie: client.getCookie() } });
  assert.equal(raw.status, 200);
  assert.equal(raw.headers.get('x-content-type-options'), 'nosniff');

  const removed = await client.call(`/api/files/${upload.data.file.id}`, { method: 'DELETE' });
  assert.equal(removed.status, 200);
  const after = await client.call('/api/files');
  assert.equal(after.data.files.length, 1);
});

test('dashboard numbers come from the database', async () => {
  const client = makeClient();
  await client.signup('dash@example.com');
  const before = await client.call('/api/dashboard');
  assert.equal(before.data.bots.total, 0);
  assert.equal(before.data.commands.total, 0);

  await client.call('/api/telegram/bots', { method: 'POST', body: { token: uniqueToken() } });
  await client.call('/api/commands', { method: 'POST', body: { trigger: 'one', platform: 'telegram', content: '1' } });
  await client.call('/api/commands', { method: 'POST', body: { trigger: 'two', platform: 'telegram', content: '2' } });

  const after = await client.call('/api/dashboard');
  assert.equal(after.data.bots.total, 1);
  assert.equal(after.data.bots.telegram, 1);
  assert.equal(after.data.commands.total, 2);
  assert.equal(after.data.commands.active, 2);
});

test('whatsapp: input validation and honest runtime state', async () => {
  const client = makeClient();
  await client.signup('wa@example.com');

  const status = await client.call('/api/whatsapp/status');
  assert.equal(status.status, 200);
  assert.equal(status.data.available, false, 'runtime disabled in this test process');
  assert.match(status.data.error, /WA_RUNTIME=off/);

  const bad = await client.call('/api/whatsapp/connections', { method: 'POST', body: { countryCode: '', phone: '12' } });
  assert.equal(bad.status, 400);

  const refused = await client.call('/api/whatsapp/connections', { method: 'POST', body: { countryCode: '212', phone: '621450587' } });
  assert.equal(refused.status, 503, 'no silent fake success when Baileys is off');
});

test('whatsapp: the connection list returns real fields, not empty objects', async () => {
  const client = makeClient();
  await client.signup('wa-list@example.com');

  // Insert a connection straight into the database: creating one through the API
  // would start a real pairing attempt, which these tests never do.
  const Database = (await import('better-sqlite3')).default;
  const db = new Database(path.join(dataDir, 'platform.db'));
  const user = db.prepare('SELECT id FROM users WHERE email=?').get('wa-list@example.com');
  const stamp = new Date().toISOString();
  db.prepare('INSERT INTO bots (id,user_id,platform,name,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)')
    .run('wa-bot-test', user.id, 'whatsapp', 'wa test', 'error', stamp, stamp);
  db.prepare(`INSERT INTO whatsapp_connections (id,user_id,bot_id,phone,country_code,method,status,created_at,updated_at,last_error)
              VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run('wa-conn-test', user.id, 'wa-bot-test', '212600000000', '212', 'pairing', 'error', stamp, stamp, 'Connection Closed');
  db.close();

  const listed = await client.call('/api/whatsapp/connections');
  assert.equal(listed.status, 200);
  const [connection] = listed.data.connections;
  assert.ok(connection, 'the connection is listed');
  assert.equal(connection.id, 'wa-conn-test', 'the id the dashboard needs is present');
  assert.equal(connection.phone, '212600000000');
  assert.equal(connection.status, 'error');
  assert.equal(connection.lastError, 'Connection Closed');
  assert.ok(connection.createdAt, 'createdAt is present so the card can show a date');
});

test('actions: reply then edit the same message with the measured latency, no user code runs', async () => {
  const client = makeClient();
  await client.signup('actions@example.com');
  const token = uniqueToken();
  const bot = (await client.call('/api/telegram/bots', { method: 'POST', body: { token } })).data.bot;
  await client.call(`/api/telegram/bots/${bot.id}/start`, { method: 'POST' });

  const plain = await client.call('/api/commands', { method: 'POST', body: { trigger: 'hello', platform: 'telegram', content: 'static reply unchanged' } });
  assert.ok(plain.status === 200 || plain.status === 201);

  const withActions = await client.call('/api/commands', { method: 'POST', body: { trigger: 'ping2', platform: 'telegram', content: 'fallback' } });
  assert.ok(withActions.data && withActions.data.command, 'command created');
  const Database = (await import('better-sqlite3')).default;
  const db = new Database(path.join(dataDir, 'platform.db'));
  db.prepare('UPDATE commands SET actions_json=? WHERE id=?').run(
    JSON.stringify([
      { type: 'reply', text: '🏓 Pong!' },
      { type: 'edit', text: '🏓 Pong!\n\n✅ البوت يعمل بنجاح\n⚡ زمن الاستجابة: {{latency}}ms\n🤖 الحالة: Online' },
    ]),
    withActions.data.command.id
  );
  db.close();

  telegram.sent.length = 0;
  pushUpdate('/ping2');
  await waitFor(() => telegram.sent.some((entry) => entry.method === 'editMessageText'), 8000);

  const first = telegram.sent.find((entry) => entry.method === 'sendMessage');
  const edited = telegram.sent.find((entry) => entry.method === 'editMessageText');
  assert.equal(first.text, '🏓 Pong!', 'the first message is the short reply');
  assert.ok(edited, 'the same message is then edited');
  assert.equal(edited.message_id, 1, 'the edit targets the message that was just sent');
  assert.match(edited.text, /زمن الاستجابة: \d+ms/, 'the measured latency is filled in by the server');
  assert.match(edited.text, /Online/);
  assert.ok(!edited.text.includes('{{'), 'no template token is left unresolved');

  telegram.sent.length = 0;
  pushUpdate('/hello');
  await waitFor(() => telegram.sent.some((entry) => entry.method === 'sendMessage'), 8000);
  const staticReply = telegram.sent.find((entry) => entry.method === 'sendMessage');
  assert.equal(staticReply.text, 'static reply unchanged', 'commands without actions keep the static behaviour');
});

test('rate limiting kicks in on repeated login attempts', async () => {
  const client = makeClient();
  let limited = false;
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await client.login('nobody@example.com', 'wrong-password');
    if (result.status === 429) {
      limited = true;
      break;
    }
  }
  assert.ok(limited, 'login is rate limited');
});

test('cold start: bots resume polling from the database after a restart', async () => {
  const client = makeClient();
  await client.signup('restart@example.com');
  const token = uniqueToken();
  const bot = (await client.call('/api/telegram/bots', { method: 'POST', body: { token } })).data.bot;
  const started = await client.call(`/api/telegram/bots/${bot.id}/start`, { method: 'POST' });
  assert.equal(started.status, 200);
  await client.call('/api/commands', { method: 'POST', body: { trigger: 'ping', platform: 'telegram', content: 'بونج بعد إعادة التشغيل' } });

  // Simulate the host sleeping or crashing and the process starting cold.
  appProcess.kill('SIGKILL');
  await sleep(700);
  appProcess = spawn(process.execPath, [path.join(ROOT, 'dist-server', 'server.js')], {
    env: spawnEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await waitForHealth(25000);

  telegram.sent.length = 0;
  pushUpdate('/ping');
  const reply = await waitFor(() => telegram.sent.find((entry) => entry.text && entry.text.includes('بونج')), 8000);
  assert.ok(reply, 'the bot resumed its poller from the database without anyone pressing start');

  const status = await client.call('/api/telegram/bots');
  const sameBot = status.data.bots.find((row) => row.id === bot.id);
  assert.equal(sameBot.status, 'connected');
});

/* ------------------------------------------------- hardened production-ish server */

async function startHardenedServer() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bots-platform-hardened-'));
  const port = 4900 + Math.floor(Math.random() * 80);
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [path.join(ROOT, 'dist-server', 'server.js')], {
    env: {
      ...process.env,
      PORT: String(port),
      HOST: '127.0.0.1',
      DATA_DIR: dir,
      TELEGRAM_API_BASE: `http://127.0.0.1:${telegram.port}`,
      WA_RUNTIME: 'off',
      EXPOSE_RESET_TOKEN: '0',
      UPLOAD_MAX_MB: '1',
      USER_STORAGE_QUOTA_MB: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const started = Date.now();
  for (;;) {
    try {
      const response = await fetch(`${url}/api/health`);
      if (response.ok) break;
    } catch {
      /* not up */
    }
    if (Date.now() - started > 20000) throw new Error('hardened server did not start');
    await sleep(200);
  }
  return { child, url, dir };
}

test('hardening: reset token is never returned unless explicitly enabled', async () => {
  const { child, url, dir } = await startHardenedServer();
  try {
    let cookie = '';
    const call = async (pathname, options = {}) => {
      const headers = { ...(options.headers || {}) };
      if (cookie) headers.cookie = cookie;
      let body;
      if (options.body !== undefined) {
        headers['content-type'] = 'application/json';
        body = JSON.stringify(options.body);
      }
      const response = await fetch(`${url}${pathname}`, { method: options.method || 'GET', headers, body });
      const setCookie = response.headers.get('set-cookie');
      if (setCookie) cookie = setCookie.split(';')[0];
      const text = await response.text();
      return { status: response.status, data: text ? JSON.parse(text) : {} };
    };

    const signup = await call('/api/auth/signup', { method: 'POST', body: { email: 'hard@example.com', password: 'StrongPass123', displayName: 'مستخدم' } });
    assert.equal(signup.status, 201);

    const reset = await call('/api/auth/password/reset/request', { method: 'POST', body: { email: 'hard@example.com' } });
    assert.equal(reset.status, 200);
    assert.equal(reset.data.resetToken, undefined, 'no token in the response when the flag is off');
    assert.equal(reset.data.expiresInMinutes, undefined);
    assert.ok(reset.data.message, 'still gives the neutral message');

    const unknown = await call('/api/auth/password/reset/request', { method: 'POST', body: { email: 'nobody@example.com' } });
    assert.equal(unknown.status, 200);
    assert.equal(unknown.data.message, reset.data.message, 'same answer for unknown emails: no account enumeration');
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hardening: upload size cap and per-user storage quota are enforced', async () => {
  const { child, url, dir } = await startHardenedServer();
  try {
    let cookie = '';
    let csrf = null;
    const signup = await fetch(`${url}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'quota@example.com', password: 'StrongPass123', displayName: 'مستخدم' }),
    });
    cookie = (signup.headers.get('set-cookie') || '').split(';')[0];
    const payload = await signup.json();
    csrf = payload.csrf;

    const send = async (bytes, name) => {
      const form = new FormData();
      form.append('file', new Blob([Buffer.alloc(bytes)], { type: 'application/pdf' }), name);
      const response = await fetch(`${url}/api/files`, { method: 'POST', headers: { cookie, 'x-csrf-token': csrf }, body: form });
      return { status: response.status, data: await response.json() };
    };

    const tooBig = await send(1_500_000, 'big.pdf');
    assert.equal(tooBig.status, 413, 'file above the 1 MB cap refused');

    const first = await send(600_000, 'one.pdf');
    assert.equal(first.status, 201);

    const overQuota = await send(600_000, 'two.pdf');
    assert.equal(overQuota.status, 413, 'second file would exceed the 1 MB quota');
    assert.match(overQuota.data.error, /التخزين/);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hardening: session cookie is marked Secure behind TLS', async () => {
  const { child, url, dir } = await startHardenedServer();
  try {
    const response = await fetch(`${url}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-proto': 'https' },
      body: JSON.stringify({ email: 'secure@example.com', password: 'StrongPass123', displayName: 'مستخدم' }),
    });
    const setCookie = response.headers.get('set-cookie') || '';
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Secure/i, 'cookie carries Secure when the request arrived over https');
    assert.match(setCookie, /SameSite=Lax/i);
  } finally {
    child.kill('SIGKILL');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hardening: a reset token can be used once only', async () => {
  const client = makeClient();
  await client.signup('once@example.com', 'StrongPass123');

  const anonymous = makeClient();
  const request = await anonymous.call('/api/auth/password/reset/request', { method: 'POST', body: { email: 'once@example.com' } });
  assert.ok(request.data.resetToken);

  const first = await anonymous.call('/api/auth/password/reset/confirm', { method: 'POST', body: { token: request.data.resetToken, password: 'SecondPass123' } });
  assert.equal(first.status, 200);

  const replay = await anonymous.call('/api/auth/password/reset/confirm', { method: 'POST', body: { token: request.data.resetToken, password: 'ThirdPass123' } });
  assert.equal(replay.status, 400, 'the same token cannot be replayed');

  const login = await makeClient().login('once@example.com', 'SecondPass123');
  assert.equal(login.status, 200);
});

test('command matching: accepted written forms, and the forms that must stay silent', async () => {
  const client = makeClient();
  await client.signup('forms@example.com');
  const token = uniqueToken();
  const bot = (await client.call('/api/telegram/bots', { method: 'POST', body: { token } })).data.bot;
  await client.call(`/api/telegram/bots/${bot.id}/start`, { method: 'POST' });
  await client.call('/api/commands', { method: 'POST', body: { trigger: 'ping', platform: 'telegram', content: 'PONG' } });
  await client.call('/api/commands', { method: 'POST', body: { trigger: 'مرحبا', platform: 'telegram', content: 'أهلاً وسهلاً' } });
  await client.call('/api/commands', { method: 'POST', body: { trigger: 'سعر', platform: 'telegram', content: 'سعر الباقة 99 درهم', responseType: 'auto' } });

  const ask = async (text) => {
    telegram.sent.length = 0;
    pushUpdate(text);
    const hit = await waitFor(() => telegram.sent.find((entry) => entry.text), 4000);
    return hit ? hit.text : null;
  };

  // accepted forms
  assert.equal(await ask('/ping'), 'PONG');
  assert.equal(await ask('/PING'), 'PONG');
  assert.equal(await ask('/Ping'), 'PONG');
  assert.equal(await ask('/ping   '), 'PONG');
  assert.equal(await ask('   /ping'), 'PONG');
  assert.equal(await ask('/ping@test_bot_' + token.split(':')[0]), 'PONG', 'own username suffix');
  assert.equal(await ask('/مرحبا'), 'أهلاً وسهلاً');
  assert.equal(await ask('/مَرْحَبَا'), 'أهلاً وسهلاً', 'Arabic diacritics normalised');
  assert.equal(await ask('/مــرحبا'), 'أهلاً وسهلاً', 'Arabic tatweel normalised');
  assert.equal(await ask('بغيت نعرف سعر الباقة'), 'سعر الباقة 99 درهم', 'keyword command inside a sentence');

  // must stay silent
  assert.equal(await ask('/ping@someone_else_bot'), null, 'a command addressed to another bot is not ours');
  assert.equal(await ask('ping'), null, 'plain text without a slash');
  assert.equal(await ask('/nope'), null, 'unregistered command');
  assert.equal(await ask(''), null, 'empty message');
});
