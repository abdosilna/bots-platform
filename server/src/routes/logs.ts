import { createRouter } from '../lib/router';
import { db } from '../lib/db';

const router = createRouter();

const TYPES = ['messages', 'executions', 'connections', 'errors', 'access'] as const;

function buildFilters(req: any, extra: string[] = []) {
  const filters: string[] = ['user_id=?', ...extra];
  const params: any[] = [(req as any).user.id];
  if (req.query.botId) {
    filters.push('bot_id=?');
    params.push(String(req.query.botId));
  }
  if (req.query.from) {
    filters.push('created_at >= ?');
    params.push(String(req.query.from));
  }
  if (req.query.to) {
    filters.push('created_at <= ?');
    params.push(String(req.query.to));
  }
  if (req.query.q) {
    filters.push('(detail LIKE ? OR action LIKE ?)');
    const like = `%${String(req.query.q)}%`;
    params.push(like, like);
  }
  return { filters, params };
}

router.get('/', async (req, res) => {
  const userId = (req as any).user.id;
  const type = String(req.query.type || 'messages');
  const limit = Math.min(Number(req.query.limit) || 100, 500);

  if (!TYPES.includes(type as any)) {
    return res.status(400).json({ error: `نوع السجل غير معروف. الأنواع: ${TYPES.join(', ')}` });
  }

  if (type === 'messages') {
    const filters = ['user_id=?'];
    const params: any[] = [userId];
    if (req.query.botId) {
      filters.push('bot_id=?');
      params.push(String(req.query.botId));
    }
    if (req.query.platform) {
      filters.push('platform=?');
      params.push(String(req.query.platform));
    }
    if (req.query.direction) {
      filters.push('direction=?');
      params.push(String(req.query.direction));
    }
    if (req.query.from) {
      filters.push('created_at >= ?');
      params.push(String(req.query.from));
    }
    if (req.query.to) {
      filters.push('created_at <= ?');
      params.push(String(req.query.to));
    }
    if (req.query.q) {
      filters.push('(text LIKE ? OR chat_id LIKE ? OR sender_name LIKE ?)');
      const like = `%${String(req.query.q)}%`;
      params.push(like, like, like);
    }
    const rows = await db
      .prepare(`SELECT * FROM messages WHERE ${filters.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit);
    return res.json({ type, rows });
  }

  if (type === 'executions') {
    const filters = ['user_id=?'];
    const params: any[] = [userId];
    if (req.query.botId) {
      filters.push('bot_id=?');
      params.push(String(req.query.botId));
    }
    if (req.query.status) {
      filters.push('status=?');
      params.push(String(req.query.status));
    }
    if (req.query.from) {
      filters.push('created_at >= ?');
      params.push(String(req.query.from));
    }
    if (req.query.to) {
      filters.push('created_at <= ?');
      params.push(String(req.query.to));
    }
    if (req.query.q) {
      filters.push('(trigger LIKE ? OR chat_id LIKE ?)');
      const like = `%${String(req.query.q)}%`;
      params.push(like, like);
    }
    const rows = await db
      .prepare(`SELECT * FROM command_executions WHERE ${filters.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit);
    return res.json({ type, rows });
  }

  if (type === 'connections') {
    const { filters, params } = buildFilters(req);
    const rows = await db
      .prepare(`SELECT * FROM connection_events WHERE ${filters.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit);
    return res.json({ type, rows });
  }

  if (type === 'errors') {
    const filters = ['user_id=?'];
    const params: any[] = [userId];
    if (req.query.botId) {
      filters.push('bot_id=?');
      params.push(String(req.query.botId));
    }
    if (req.query.from) {
      filters.push('created_at >= ?');
      params.push(String(req.query.from));
    }
    if (req.query.to) {
      filters.push('created_at <= ?');
      params.push(String(req.query.to));
    }
    if (req.query.q) {
      filters.push('(message LIKE ? OR source LIKE ?)');
      const like = `%${String(req.query.q)}%`;
      params.push(like, like);
    }
    const rows = await db
      .prepare(`SELECT * FROM error_logs WHERE ${filters.join(' AND ')} ORDER BY created_at DESC LIMIT ?`)
      .all(...params, limit);
    return res.json({ type, rows });
  }

  // access log: only the user's own security events
  const rows = await db
    .prepare(`SELECT * FROM access_logs WHERE user_id=? ORDER BY created_at DESC LIMIT ?`)
    .all(userId, limit);
  return res.json({ type: 'access', rows });
});

export default router;
