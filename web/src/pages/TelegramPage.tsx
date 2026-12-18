import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Play, Square, RefreshCw, Trash2, Send, ShieldAlert, HelpCircle } from 'lucide-react';
import { api, formatDate, timeAgo } from '../lib/api';
import { Button, Card, CardHead, Badge, EmptyState, Field, Modal, statusLabel, statusTone, toast } from '../components/ui';

export default function TelegramPage({ onChanged }: { onChanged?: () => void }) {
  const [bots, setBots] = useState<any[]>([]);
  const [max, setMax] = useState(10);
  const [loading, setLoading] = useState(true);
  const [adding, setAdding] = useState(false);
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);

  const load = useCallback(async () => {
    try {
      const data = await api('/telegram/bots');
      setBots(data.bots);
      setMax(data.max);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(load, 8000);
    return () => clearInterval(timer);
  }, [load]);

  const addBot = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('add');
    setError(null);
    try {
      const data = await api('/telegram/bots', { method: 'POST', body: { token } });
      toast(`تم التحقق من البوت: ${data.verified.name}`, 'success');
      setToken('');
      setAdding(false);
      await load();
      onChanged?.();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const action = async (botId: string, path: string, method = 'POST', successMessage?: string) => {
    setBusy(botId + path);
    setError(null);
    try {
      const data = await api(`/telegram/bots/${botId}${path}`, { method });
      if (successMessage) toast(successMessage, 'success');
      if (path === '/test' && data.ok) toast(`الاتصال سليم: ${data.telegram.name}`, 'success');
      await load();
      onChanged?.();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const remove = async (botId: string) => {
    if (!window.confirm('حذف البوت وأوامره الخاصة؟ لا يمكن التراجع.')) return;
    await action(botId, '', 'DELETE', 'تم حذف البوت');
  };

  return (
    <>
      {error ? <div className="alert alert-error">{error}</div> : null}

      <Card>
        <CardHead
          title="بوتات تيليغرام"
          subtitle={`${bots.length} من ${max} بوتات. التوكن يُتحقق منه عبر Telegram ويُخزن مشفراً.`}
          actions={
            <>
              <Button variant="ghost" size="sm" onClick={() => setShowHelp(true)}>
                <HelpCircle size={15} /> كيف أحصل على توكن؟
              </Button>
              <Button size="sm" onClick={() => setAdding(true)}>
                <Plus size={15} /> إضافة بوت
              </Button>
            </>
          }
        />
        <div className="card-body">
          {loading ? (
            <div className="muted">جارٍ التحميل…</div>
          ) : bots.length === 0 ? (
            <EmptyState
              title="لا بوتات بعد"
              hint="أضف توكن بوت من BotFather وسيتحقق النظام منه مباشرة مع Telegram."
              icon={<Send size={22} />}
              action={
                <Button size="sm" onClick={() => setAdding(true)}>
                  <Plus size={15} /> إضافة أول بوت
                </Button>
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>البوت</th>
                    <th>الحالة</th>
                    <th>التوكن</th>
                    <th>آخر نشاط</th>
                    <th>آخر خطأ</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {bots.map((bot) => (
                    <tr key={bot.id}>
                      <td>
                        <div style={{ fontWeight: 700 }}>{bot.name}</div>
                        <div className="tiny mono">@{bot.username || '—'}</div>
                      </td>
                      <td>
                        <Badge tone={statusTone(bot.status)} dot>
                          {statusLabel(bot.status)}
                        </Badge>
                      </td>
                      <td className="mono tiny">{bot.tokenHint}</td>
                      <td className="tiny">{bot.lastSeenAt ? timeAgo(bot.lastSeenAt) : '—'}</td>
                      <td className="tiny" style={{ maxWidth: 220, color: bot.lastError ? 'var(--red)' : 'var(--ink-400)' }}>
                        {bot.lastError || '—'}
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                          {bot.running ? (
                            <Button size="sm" variant="ghost" loading={busy === bot.id + '/stop'} onClick={() => action(bot.id, '/stop')}>
                              <Square size={14} /> إيقاف
                            </Button>
                          ) : (
                            <Button size="sm" loading={busy === bot.id + '/start'} onClick={() => action(bot.id, '/start', 'POST', 'تم تشغيل البوت')}>
                              <Play size={14} /> تشغيل
                            </Button>
                          )}
                          <Button size="sm" variant="ghost" loading={busy === bot.id + '/test'} onClick={() => action(bot.id, '/test')}>
                            <RefreshCw size={14} /> اختبار
                          </Button>
                          <Button size="sm" variant="danger" loading={busy === bot.id} onClick={() => remove(bot.id)}>
                            <Trash2 size={14} />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </Card>

      {adding ? (
        <Modal title="إضافة بوت تيليغرام" onClose={() => setAdding(false)}>
          <form className="stack" onSubmit={addBot} id="add-bot-form">
            <Field label="Bot Token" hint="يُتحقق منه مع Telegram قبل الحفظ، ثم يُخزن مشفراً ولا يظهر مرة أخرى.">
              <input className="input mono" value={token} onChange={(event) => setToken(event.target.value)} placeholder="123456789:AAH..." dir="ltr" required />
            </Field>
            <div className="alert alert-warn">
              <ShieldAlert size={16} />
              <span>التوكن سري: من يملكه يملك البوت. لا تشاركه ولا تضعه في أي كود أو مستودع.</span>
            </div>
            <div className="alert alert-info">
              <HelpCircle size={16} />
              <span>
                افتح Telegram، ابحث عن <strong>@BotFather</strong> الرسمي، أرسل <span className="mono">/newbot</span>، اختر اسماً واسم مستخدم ينتهي بـ
                <span className="mono"> bot</span>، ثم انسخ التوكن والصقه هنا.
              </span>
            </div>
          </form>
          <div className="row" style={{ marginTop: 8 }}>
            <Button form="add-bot-form" type="submit" loading={busy === 'add'}>
              التحقق وإضافة البوت
            </Button>
            <Button variant="ghost" onClick={() => setAdding(false)}>
              إلغاء
            </Button>
          </div>
        </Modal>
      ) : null}

      {showHelp ? (
        <Modal title="كيف تحصل على توكن بوت" onClose={() => setShowHelp(false)}>
          <ol style={{ paddingInlineStart: 20, lineHeight: 2, margin: 0 }}>
            <li>افتح تطبيق Telegram.</li>
            <li>ابحث عن الحساب الرسمي <strong>@BotFather</strong> (العلم الأزرق للتحقق).</li>
            <li>ابدأ المحادثة معه.</li>
            <li>أرسل الأمر <span className="mono">/newbot</span>.</li>
            <li>اختر اسماً للبوت، ثم اسم مستخدم ينتهي بـ <span className="mono">bot</span>.</li>
            <li>سيصلك توكن بالشكل <span className="mono">123456789:AA...</span>.</li>
            <li>انسخه والصقه في المنصة، وسيتحقق النظام منه مباشرة.</li>
          </ol>
          <div className="alert alert-warn">
            <ShieldAlert size={16} />
            <span>لا تشارك التوكن مع أي شخص. من يملكه يستطيع التحكم بالبوت بالكامل.</span>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
