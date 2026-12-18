import http from 'http';
import fs from 'fs';
import path from 'path';
import express from 'express';
import cookieParser from 'cookie-parser';
import { WebSocketServer } from 'ws';

import { HOST, PORT, PUBLIC_DIR, RUNS_API, RUNS_RUNTIME, RUNTIME_MODE, TELEGRAM_API_BASE } from './lib/config';
import { attachSession, loadSession, requireAuth, requireCsrf, SESSION_COOKIE } from './lib/auth';
import { db, logError, initDb } from './lib/db';
import { computeStats } from './routes/dashboard';
import authRoutes from './routes/auth';
import telegramRoutes from './routes/telegram';
import whatsappRoutes from './routes/whatsapp';
import commandRoutes from './routes/commands';
import fileRoutes from './routes/files';
import logRoutes from './routes/logs';
import { runningBots, stopAll as stopTelegram } from './runtime/telegram';
import { runningConnections, stopAll as stopWhatsapp, whatsappAvailable } from './runtime/whatsapp';
import { cacheStats } from './engine/commands';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' ws: wss:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  );
  next();
});

app.use(express.json({ limit: '1mb' }));
app.use(cookieParser());
app.use(attachSession);

// Deliberately does no database work and writes no rows: a keep-alive pinger
// can hit this every ten minutes without touching storage or logs.
app.get('/api/health', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ ok: true, mode: RUNTIME_MODE });
});

// Public auth endpoints (signup, login, session, password reset) live here.
app.use('/api/auth', authRoutes);

// Everything past this line needs a real session and the CSRF token.
app.use('/api', requireAuth, requireCsrf);

app.get('/api/dashboard', async (req, res) => {
  res.json(await computeStats((req as any).user.id));
});

app.get('/api/system', (_req, res) => {
  res.json({
    mode: RUNTIME_MODE,
    uptimeSeconds: Math.round(process.uptime()),
    node: process.version,
    telegramApiBase: TELEGRAM_API_BASE,
    telegramWorkers: runningBots().length,
    whatsapp: whatsappAvailable(),
    whatsappSessions: runningConnections().length,
    commandCache: cacheStats(),
    database: 'sqlite (WAL)',
  });
});

app.use('/api/telegram', telegramRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/commands', commandRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/logs', logRoutes);

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'المسار غير موجود' });
});

/* ---------------------------------------------------------------- frontend */

if (fs.existsSync(PUBLIC_DIR)) {
  app.use(express.static(PUBLIC_DIR, { index: false, maxAge: '1h' }));
  app.get('*', (_req, res) => {
    res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.type('text/plain').send('واجهة المستخدم لم تُبنَ بعد. شغّل: npm run build');
  });
}

app.use((error: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  logError({ source: 'http', message: error?.message || String(error), stack: error?.stack });
  if (res.headersSent) return;
  res.status(500).json({ error: 'خطأ داخلي في الخادم' });
});

/* --------------------------------------------------------------- websocket */

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index > -1) out[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return out;
}

function setupWebSocket(server: http.Server) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  wss.on('connection', async (socket, req) => {
    // Only same-origin pages may open the feed, so a foreign page cannot ride a
    // logged-in cookie.
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) {
          socket.close(4003, 'origin not allowed');
          return;
        }
      } catch {
        socket.close(4003, 'origin not allowed');
        return;
      }
    }
    const cookies = parseCookies(req.headers.cookie);
    const loaded = await loadSession(cookies[SESSION_COOKIE]);
    if (!loaded) {
      socket.close(4001, 'unauthorized');
      return;
    }
    const userId = loaded.user.id;
    const push = async () => {
      if (socket.readyState !== socket.OPEN) return;
      try {
        socket.send(JSON.stringify({ type: 'stats', data: await computeStats(userId) }));
      } catch {
        /* ignore */
      }
    };
    await push();
    const timer = setInterval(() => void push(), 5000);
    socket.on('close', () => clearInterval(timer));
    socket.on('error', () => clearInterval(timer));
  });
  return wss;
}

/* ------------------------------------------------------------------ launch */

export function createServer() {
  const server = http.createServer(app);
  const wss = setupWebSocket(server);
  return { server, wss };
}

process.on('unhandledRejection', (reason: any) => {
  void logError({ source: 'unhandled_rejection', message: reason?.message || String(reason), stack: reason?.stack });
});

async function main() {
  await initDb();
  if (!RUNS_API) {
    // runtime-only process
    await startRuntime();
    setInterval(() => undefined, 60_000);
    return;
  }
  const { server } = createServer();
  server.listen(PORT, HOST, async () => {
    // eslint-disable-next-line no-console
    console.log(`[bots-platform] http://${HOST}:${PORT}  mode=${RUNTIME_MODE}`);
    if (RUNS_RUNTIME) await startRuntime();
  });

  const shutdown = () => {
    void stopTelegram();
    void stopWhatsapp();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

export async function startRuntime() {
  const { syncTelegramBots } = await import('./runtime/telegram');
  const { syncWhatsAppConnections } = await import('./runtime/whatsapp');
  await syncTelegramBots();
  await syncWhatsAppConnections();
  // eslint-disable-next-line no-console
  console.log('[bots-platform] bot runtime started');

  // Supervisor: after a cold start, a crash, or a host waking the service up,
  // every bot and WhatsApp session that the database says should be live is
  // brought back without a human. Cheap: it only queries statuses and skips
  // anything already running.
  const interval = setInterval(async () => {
    try {
      await syncTelegramBots();
      await syncWhatsAppConnections();
    } catch (error: any) {
      await logError({ source: 'runtime_supervisor', message: error?.message || String(error), stack: error?.stack });
    }
  }, 60_000);
  interval.unref?.();
}

if (require.main === module) {
  main().catch((error) => {
    // eslint-disable-next-line no-console
    console.error('[bots-platform] failed to start', error);
    logError({ source: 'startup', message: error?.message || String(error), stack: error?.stack });
    process.exit(1);
  });
}

export default app;
