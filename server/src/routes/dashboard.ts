import { db } from '../lib/db';
import { isRunning as telegramRunning, runningBots } from '../runtime/telegram';
import { isWhatsAppRunning, runningConnections, whatsappAvailable } from '../runtime/whatsapp';

function scalar(sql: string, ...params: any[]): number {
  const row = db.prepare(sql).get(...params) as any;
  return row ? Number(Object.values(row)[0] || 0) : 0;
}

export function computeStats(userId: string) {
  const now = Date.now();
  const iso = (ms: number) => new Date(ms).toISOString();

  const botsTotal = scalar(`SELECT COUNT(*) FROM bots WHERE user_id=?`, userId);
  const telegramBots = scalar(`SELECT COUNT(*) FROM bots WHERE user_id=? AND platform='telegram'`, userId);
  const whatsappBots = scalar(`SELECT COUNT(*) FROM bots WHERE user_id=? AND platform='whatsapp'`, userId);
  const connectedBots = scalar(`SELECT COUNT(*) FROM bots WHERE user_id=? AND status='connected'`, userId);

  const sent = scalar(`SELECT COUNT(*) FROM messages WHERE user_id=? AND direction='out' AND status='ok'`, userId);
  const received = scalar(`SELECT COUNT(*) FROM messages WHERE user_id=? AND direction='in'`, userId);
  const failedMessages = scalar(`SELECT COUNT(*) FROM messages WHERE user_id=? AND status='failed'`, userId);
  const uniqueChats = scalar(`SELECT COUNT(DISTINCT chat_id) FROM messages WHERE user_id=?`, userId);

  const commandsTotal = scalar(`SELECT COUNT(*) FROM commands WHERE user_id=?`, userId);
  const commandsActive = scalar(`SELECT COUNT(*) FROM commands WHERE user_id=? AND enabled=1`, userId);
  const filesTotal = scalar(`SELECT COUNT(*) FROM files WHERE user_id=?`, userId);
  const filesBytes = scalar(`SELECT COALESCE(SUM(size),0) FROM files WHERE user_id=?`, userId);

  const executionsTotal = scalar(`SELECT COUNT(*) FROM command_executions WHERE user_id=?`, userId);
  const executionsOk = scalar(`SELECT COUNT(*) FROM command_executions WHERE user_id=? AND status='success'`, userId);
  const executionsFailed = scalar(`SELECT COUNT(*) FROM command_executions WHERE user_id=? AND status='failed'`, userId);
  const avgLatency = scalar(`SELECT COALESCE(AVG(latency_ms),0) FROM command_executions WHERE user_id=?`, userId);

  const messagesLastMinute = scalar(
    `SELECT COUNT(*) FROM messages WHERE user_id=? AND created_at >= ?`,
    userId,
    iso(now - 60_000)
  );
  const messagesLast5 = scalar(
    `SELECT COUNT(*) FROM messages WHERE user_id=? AND created_at >= ?`,
    userId,
    iso(now - 300_000)
  );
  const errorsLastHour = scalar(
    `SELECT COUNT(*) FROM error_logs WHERE user_id=? AND created_at >= ?`,
    userId,
    iso(now - 3_600_000)
  );

  const hourly: Array<{ hour: string; incoming: number; outgoing: number }> = [];
  for (let i = 11; i >= 0; i -= 1) {
    const start = new Date(now - i * 3_600_000);
    start.setMinutes(0, 0, 0);
    const end = new Date(start.getTime() + 3_600_000);
    hourly.push({
      hour: start.toISOString().slice(11, 16),
      incoming: scalar(
        `SELECT COUNT(*) FROM messages WHERE user_id=? AND direction='in' AND created_at>=? AND created_at<?`,
        userId,
        start.toISOString(),
        end.toISOString()
      ),
      outgoing: scalar(
        `SELECT COUNT(*) FROM messages WHERE user_id=? AND direction='out' AND created_at>=? AND created_at<?`,
        userId,
        start.toISOString(),
        end.toISOString()
      ),
    });
  }

  const wa = whatsappAvailable();
  const activeWhatsappSessions = runningConnections().filter((s) => s.userId === userId && isWhatsAppRunning(s.connectionId)).length;
  const activeTelegramWorkers = runningBots().filter((b) => b.userId === userId && telegramRunning(b.botId)).length;

  const memory = process.memoryUsage();

  return {
    generatedAt: new Date().toISOString(),
    bots: { total: botsTotal, telegram: telegramBots, whatsapp: whatsappBots, connected: connectedBots },
    messages: {
      sent,
      received,
      failed: failedMessages,
      uniqueChats,
      lastMinute: messagesLastMinute,
      perMinute: Number((messagesLast5 / 5).toFixed(2)),
    },
    commands: { total: commandsTotal, active: commandsActive, executions: executionsTotal, success: executionsOk, failed: executionsFailed },
    files: { total: filesTotal, bytes: filesBytes },
    performance: {
      avgLatencyMs: Number(avgLatency.toFixed(1)),
      successRate: executionsTotal ? Number(((executionsOk / executionsTotal) * 100).toFixed(1)) : 100,
      errorRate: executionsTotal ? Number(((executionsFailed / executionsTotal) * 100).toFixed(1)) : 0,
      errorsLastHour,
    },
    resources: {
      memoryMb: Number((memory.rss / 1024 / 1024).toFixed(1)),
      heapMb: Number((memory.heapUsed / 1024 / 1024).toFixed(1)),
      uptimeSeconds: Math.round(process.uptime()),
      loadAvg: typeof (process as any).loadAvg === 'function' ? (process as any).loadAvg().map((n: number) => Number(n.toFixed(2))) : [],
    },
    services: {
      database: 'online',
      telegramRuntime: { active: activeTelegramWorkers },
      whatsappRuntime: { available: wa.available, error: wa.error, active: activeWhatsappSessions },
      api: 'online',
    },
    series: { hourly },
  };
}
