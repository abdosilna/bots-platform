import React, { useCallback, useEffect, useState } from 'react';
import { Plus, Play, Square, Trash2, MessageCircle, QrCode, Link2, ShieldAlert, RefreshCw } from 'lucide-react';
import { api, formatDate, timeAgo } from '../lib/api';
import { Button, Card, CardHead, Badge, EmptyState, Field, Modal, statusLabel, statusTone, toast } from '../components/ui';

const COUNTRY_CODES = [
  ['212', 'المغرب (+212)'],
  ['213', 'الجزائر (+213)'],
  ['216', 'تونس (+216)'],
  ['218', 'ليبيا (+218)'],
  ['222', 'موريتانيا (+222)'],
  ['20', 'مصر (+20)'],
  ['966', 'السعودية (+966)'],
  ['971', 'الإمارات (+971)'],
  ['974', 'قطر (+974)'],
  ['965', 'الكويت (+965)'],
  ['973', 'البحرين (+973)'],
  ['968', 'عمان (+968)'],
  ['962', 'الأردن (+962)'],
  ['964', 'العراق (+964)'],
  ['961', 'لبنان (+961)'],
  ['970', 'فلسطين (+970)'],
  ['963', 'سوريا (+963)'],
  ['967', 'اليمن (+967)'],
  ['249', 'السودان (+249)'],
  ['90', 'تركيا (+90)'],
  ['33', 'فرنسا (+33)'],
  ['34', 'إسبانيا (+34)'],
  ['44', 'بريطانيا (+44)'],
  ['49', 'ألمانيا (+49)'],
  ['1', 'أمريكا وكندا (+1)'],
];

export default function WhatsAppPage({ onChanged }: { onChanged?: () => void }) {
  const [connections, setConnections] = useState<any[]>([]);
  const [runtime, setRuntime] = useState<{ available: boolean; error: string | null }>({ available: true, error: null });
  const [max, setMax] = useState(5);
  const [adding, setAdding] = useState(false);
  const [countryCode, setCountryCode] = useState('212');
  const [phone, setPhone] = useState('');
  const [method, setMethod] = useState<'pairing' | 'qr'>('pairing');
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api('/whatsapp/connections');
      setConnections(data.connections);
      setRuntime(data.runtime);
      setMax(data.max);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(load, 4000);
    return () => clearInterval(timer);
  }, [load]);

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('add');
    setError(null);
    try {
      const data = await api('/whatsapp/connections', { method: 'POST', body: { countryCode, phone, method } });
      if (data.warning) toast(data.warning, 'error');
      else toast('تم إنشاء الاتصال، أكمل الاقتران من هاتفك', 'success');
      setPhone('');
      setAdding(false);
      await load();
      onChanged?.();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const act = async (id: string, path: string, method = 'POST', message?: string) => {
    setBusy(id + path + method);
    setError(null);
    try {
      await api(`/whatsapp/connections/${id}${path}`, { method });
      if (message) toast(message, 'success');
      await load();
      onChanged?.();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {error ? <div className="alert alert-error">{error}</div> : null}
      {!runtime.available ? (
        <div className="alert alert-warn">
          <ShieldAlert size={16} />
          <span>مكتبة Baileys غير محمّلة على الخادم: {runtime.error}. تيليغرام يعمل، وواتساب يحتاج تثبيت الحزمة.</span>
        </div>
      ) : null}

      <Card>
        <CardHead
          title="اتصالات واتساب"
          subtitle={`${connections.length} من ${max} اتصالات. كل اتصال بجلسة مشفرة مستقلة، والاقتران يتم برقمك أنت.`}
          actions={
            <Button size="sm" onClick={() => setAdding(true)}>
              <Plus size={15} /> إضافة اتصال
            </Button>
          }
        />
        <div className="card-body">
          {connections.length === 0 ? (
            <EmptyState
              title="لا أرقام مرتبطة"
              hint="أضف رقمك، ثم أدخل رمز الاقتران في واتساب من: الأجهزة المرتبطة ← ربط جهاز."
              icon={<MessageCircle size={22} />}
              action={
                <Button size="sm" onClick={() => setAdding(true)}>
                  <Plus size={15} /> ربط رقم
                </Button>
              }
            />
          ) : (
            <div className="stack">
              {connections.map((connection) => (
                <div key={connection.id} style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 14 }}>
                  <div className="row-between">
                    <div>
                      <div className="row" style={{ gap: 8 }}>
                        <strong style={{ direction: 'ltr' }}>+{connection.phone}</strong>
                        <Badge tone={statusTone(connection.status)} dot>
                          {statusLabel(connection.status)}
                        </Badge>
                      </div>
                      <div className="tiny">
                        أضيف {formatDate(connection.createdAt)} · آخر اتصال {connection.lastConnectedAt ? timeAgo(connection.lastConnectedAt) : '—'}
                      </div>
                      {connection.lastError ? <div className="tiny" style={{ color: 'var(--red)' }}>{connection.lastError}</div> : null}
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      {connection.running ? (
                        <Button size="sm" variant="ghost" loading={busy === connection.id + '/stopPOST'} onClick={() => act(connection.id, '/stop')}>
                          <Square size={14} /> فصل
                        </Button>
                      ) : (
                        <Button size="sm" loading={busy === connection.id + '/startPOST'} onClick={() => act(connection.id, '/start', 'POST', 'جارٍ إعادة الاتصال')}>
                          <RefreshCw size={14} /> إعادة الاتصال
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" loading={busy === connection.id + '/session/DELETE'} onClick={() => act(connection.id, '/session', 'DELETE', 'تم حذف الجلسة')}>
                        حذف الجلسة
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        loading={busy === connection.id + 'DELETE'}
                        onClick={() => {
                          if (window.confirm('حذف الاتصال وأوامره الخاصة؟')) void act(connection.id, '', 'DELETE', 'تم حذف الاتصال');
                        }}
                      >
                        <Trash2 size={14} />
                      </Button>
                    </div>
                  </div>

                  {connection.pairingCode ? (
                    <div style={{ marginTop: 14 }}>
                      <div className="pairing-code">{connection.pairingCode}</div>
                      <p className="muted" style={{ marginTop: 8 }}>
                        افتح واتساب في هاتفك ← الإعدادات ← الأجهزة المرتبطة ← ربط جهاز ← الربط برقم الهاتف، وأدخل هذا الرمز. ينتهي بعد دقائق.
                      </p>
                    </div>
                  ) : null}

                  {connection.pairingExpired && !connection.pairingCode ? (
                    <p className="muted" style={{ marginTop: 10, color: 'var(--red)' }}>
                      انتهت صلاحية كود الاقتران. اضغط «إعادة الاتصال» باش تاخد كود جديد، ولا اختار طريقة QR من جديد.
                    </p>
                  ) : null}

                  {connection.qrData ? (
                    <div style={{ marginTop: 14 }} className="row" >
                      <div className="qr-frame">
                        <img src={connection.qrData} alt="QR" width={200} height={200} />
                      </div>
                      <p className="muted" style={{ maxWidth: 280 }}>
                        امسح الرمز من واتساب: الأجهزة المرتبطة ← ربط جهاز. الرمز يتجدد تلقائياً.
                      </p>
                    </div>
                  ) : null}

                  {connection.status === 'awaiting_pairing' && !connection.pairingCode && !connection.qrData ? (
                    <p className="muted" style={{ marginTop: 10 }}>
                      جارٍ توليد رمز الاقتران من واتساب…
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      {adding ? (
        <Modal title="ربط رقم واتساب" onClose={() => setAdding(false)}>
          <form className="stack" onSubmit={add} id="add-wa-form">
            <div className="grid grid-2">
              <Field label="مفتاح الدولة">
                <select className="select" value={countryCode} onChange={(event) => setCountryCode(event.target.value)}>
                  {COUNTRY_CODES.map(([code, label]) => (
                    <option key={code} value={code}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="رقم الهاتف" hint="بدون مفتاح الدولة وبدون الصفر الأول">
                <input className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="621450587" dir="ltr" required />
              </Field>
            </div>
            <Field label="طريقة الربط">
              <select className="select" value={method} onChange={(event) => setMethod(event.target.value as 'pairing' | 'qr')}>
                <option value="pairing">رمز اقتران (Pairing Code)</option>
                <option value="qr">رمز QR</option>
              </select>
            </Field>
            <div className="alert alert-info">
              <Link2 size={16} />
              <span>الجلسة تُحفظ مشفرة، فلا تحتاج إعادة الربط عند إعادة تشغيل الخادم. افصل الجهاز من واتساب في أي وقت.</span>
            </div>
          </form>
          <div className="row" style={{ marginTop: 8 }}>
            <Button form="add-wa-form" type="submit" loading={busy === 'add'}>
              بدء الاتصال
            </Button>
            <Button variant="ghost" onClick={() => setAdding(false)}>
              إلغاء
            </Button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
