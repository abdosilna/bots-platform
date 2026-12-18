import React, { useCallback, useEffect, useState } from 'react';
import { RefreshCw, Search, ScrollText } from 'lucide-react';
import { api, formatDate } from '../lib/api';
import { Button, Card, CardHead, Badge, EmptyState } from '../components/ui';

const TABS = [
  ['messages', 'سجل الرسائل'],
  ['executions', 'تنفيذ الأوامر'],
  ['connections', 'سجل الاتصالات'],
  ['errors', 'سجل الأخطاء'],
  ['access', 'محاولات الوصول'],
];

export default function LogsPage() {
  const [type, setType] = useState('messages');
  const [rows, setRows] = useState<any[]>([]);
  const [bots, setBots] = useState<any[]>([]);
  const [botId, setBotId] = useState('');
  const [query, setQuery] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const params = new URLSearchParams({ type, limit: '150' });
    if (botId) params.set('botId', botId);
    if (query) params.set('q', query);
    if (from) params.set('from', new Date(from).toISOString());
    if (to) params.set('to', new Date(to).toISOString());
    try {
      const data = await api(`/logs?${params.toString()}`);
      setRows(data.rows);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [type, botId, query, from, to]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    api('/telegram/bots')
      .then((data) => setBots(data.bots.map((bot: any) => ({ id: bot.id, label: `تيليغرام · ${bot.name}` }))))
      .catch(() => undefined);
    api('/whatsapp/connections')
      .then((data) => setBots((current) => [...current, ...data.connections.map((connection: any) => ({ id: connection.botId, label: `واتساب · +${connection.phone}` }))]))
      .catch(() => undefined);
  }, []);

  return (
    <>
      {error ? <div className="alert alert-error">{error}</div> : null}

      <Card>
        <div className="tabs">
          {TABS.map(([key, label]) => (
            <button key={key} className={`tab ${type === key ? 'active' : ''}`} onClick={() => setType(key)}>
              {label}
            </button>
          ))}
        </div>
        <div className="card-body">
          <div className="row" style={{ marginBottom: 14 }}>
            <select className="select" style={{ width: 200 }} value={botId} onChange={(event) => setBotId(event.target.value)}>
              <option value="">كل البوتات</option>
              {bots.map((bot) => (
                <option key={bot.id} value={bot.id}>
                  {bot.label}
                </option>
              ))}
            </select>
            <div className="row" style={{ gap: 6, border: '1px solid var(--line-strong)', borderRadius: 10, padding: '0 10px', background: '#fff' }}>
              <Search size={15} color="var(--ink-400)" />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="بحث في التفاصيل"
                style={{ border: 0, outline: 'none', padding: '9px 0', fontSize: 13, width: 180 }}
              />
            </div>
            <input className="input" style={{ width: 170 }} type="datetime-local" value={from} onChange={(event) => setFrom(event.target.value)} />
            <input className="input" style={{ width: 170 }} type="datetime-local" value={to} onChange={(event) => setTo(event.target.value)} />
            <Button size="sm" variant="ghost" loading={loading} onClick={load}>
              <RefreshCw size={14} /> تحديث
            </Button>
          </div>

          {rows.length === 0 ? (
            <EmptyState title="لا سجلات مطابقة" hint="غيّر الفلاتر أو أرسل رسالة إلى بوت ليظهر السجل" icon={<ScrollText size={22} />} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>{columnsFor(type).map((column) => <th key={column}>{column}</th>)}</tr>
                </thead>
                <tbody>
                  {rows.map((row) => (
                    <tr key={row.id}>
                      {cellsFor(type, row).map((cell, index) => (
                        <td key={index} style={{ maxWidth: 320 }}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>
    </>
  );
}

function columnsFor(type: string): string[] {
  if (type === 'messages') return ['الوقت', 'الاتجاه', 'المنصة', 'المحادثة', 'المرسل', 'النص', 'الحالة'];
  if (type === 'executions') return ['الوقت', 'الأمر', 'المنصة', 'المحادثة', 'النتيجة', 'الزمن', 'الخطأ'];
  if (type === 'connections') return ['الوقت', 'الحدث', 'المنصة', 'البوت', 'التفاصيل'];
  if (type === 'errors') return ['الوقت', 'المصدر', 'المنصة', 'الرسالة'];
  return ['الوقت', 'الإجراء', 'العنوان', 'التفاصيل'];
}

function cellsFor(type: string, row: any): React.ReactNode[] {
  if (type === 'messages') {
    return [
      formatDate(row.created_at),
      <Badge tone={row.direction === 'in' ? 'sky' : 'violet'}>{row.direction === 'in' ? 'وارد' : 'صادر'}</Badge>,
      row.platform,
      <span className="mono tiny">{row.chat_id}</span>,
      row.sender_name || '—',
      <span style={{ display: 'block', maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{row.text}</span>,
      row.status === 'ok' ? <Badge tone="green">تم</Badge> : <Badge tone="red">{row.status}</Badge>,
    ];
  }
  if (type === 'executions') {
    return [
      formatDate(row.created_at),
      <span className="mono">/{row.trigger}</span>,
      row.platform,
      <span className="mono tiny">{row.chat_id}</span>,
      row.status === 'success' ? <Badge tone="green">نجح</Badge> : row.status === 'denied' ? <Badge tone="amber">مرفوض</Badge> : <Badge tone="red">فشل</Badge>,
      `${row.latency_ms ?? 0} ms`,
      row.error || '—',
    ];
  }
  if (type === 'connections') {
    return [formatDate(row.created_at), <Badge tone="sky">{row.event}</Badge>, row.platform, <span className="mono tiny">{row.bot_id || '—'}</span>, row.detail || '—'];
  }
  if (type === 'errors') {
    return [formatDate(row.created_at), row.source, row.platform || '—', <span style={{ color: 'var(--red)' }}>{row.message}</span>];
  }
  return [formatDate(row.created_at), row.action, <span className="mono tiny">{row.ip || '—'}</span>, row.detail || '—'];
}
