import React, { useEffect, useState } from 'react';
import { ShieldCheck, Monitor, Server, KeyRound, User } from 'lucide-react';
import { api, formatDate } from '../lib/api';
import { Button, Card, CardHead, Field, Badge, toast } from '../components/ui';

export default function SettingsPage({ user, onUser }: { user: any; onUser: (user: any) => void }) {
  const [displayName, setDisplayName] = useState(user.display_name || '');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [sessions, setSessions] = useState<any[]>([]);
  const [current, setCurrent] = useState('');
  const [system, setSystem] = useState<any>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api('/auth/sessions').then((data) => {
      setSessions(data.sessions);
      setCurrent(data.current);
    }).catch(() => undefined);
    api('/system').then(setSystem).catch(() => undefined);
  };

  useEffect(load, []);

  const saveName = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('name');
    try {
      const data = await api('/auth/profile', { method: 'PATCH', body: { displayName } });
      onUser(data.user);
      toast('تم تحديث الاسم', 'success');
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const changePassword = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy('password');
    setError(null);
    try {
      await api('/auth/password/change', { method: 'POST', body: { currentPassword, newPassword } });
      setCurrentPassword('');
      setNewPassword('');
      toast('تم تغيير كلمة المرور، وأُخرجت الجلسات الأخرى', 'success');
      load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  };

  const revoke = async (id: string) => {
    try {
      await api(`/auth/sessions/${id}`, { method: 'DELETE' });
      load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <>
      {error ? <div className="alert alert-error">{error}</div> : null}

      <div className="grid grid-2">
        <Card>
          <CardHead title="الملف الشخصي" subtitle="حساب واحد لكل مستخدم" />
          <div className="card-body stack">
            <Field label="الاسم">
              <input className="input" value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
            </Field>
            <Field label="البريد الإلكتروني">
              <input className="input" value={user.email} disabled dir="ltr" />
            </Field>
            <Button onClick={saveName as any} loading={busy === 'name'}>
              <User size={15} /> حفظ الاسم
            </Button>
            <p className="tiny">تاريخ الإنشاء: {formatDate(user.created_at)}</p>
          </div>
        </Card>

        <Card>
          <CardHead title="كلمة المرور" subtitle="scrypt مع ملح فريد لكل حساب" />
          <form className="card-body stack" onSubmit={changePassword}>
            <Field label="كلمة المرور الحالية">
              <input className="input" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required />
            </Field>
            <Field label="كلمة المرور الجديدة" hint="8 أحرف على الأقل">
              <input className="input" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required minLength={8} />
            </Field>
            <Button type="submit" variant="violet" loading={busy === 'password'}>
              <KeyRound size={15} /> تغيير كلمة المرور
            </Button>
          </form>
        </Card>
      </div>

      <Card>
        <CardHead title="الجلسات النشطة" subtitle="يمكنك إخراج أي جهاز دون تغيير كلمة المرور" />
        <div className="card-body">
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>الجهاز</th>
                  <th>العنوان</th>
                  <th>بدأت</th>
                  <th>آخر نشاط</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {sessions.map((session) => (
                  <tr key={session.id}>
                    <td style={{ maxWidth: 320, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {session.user_agent || 'جهاز غير معروف'}
                      {session.id === current ? <Badge tone="green">الحالية</Badge> : null}
                    </td>
                    <td className="mono tiny">{session.ip || '—'}</td>
                    <td className="tiny">{formatDate(session.created_at)}</td>
                    <td className="tiny">{formatDate(session.last_seen_at)}</td>
                    <td>
                      {session.id !== current && !session.revoked_at ? (
                        <Button size="sm" variant="ghost" onClick={() => revoke(session.id)}>
                          إخراج
                        </Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </Card>

      {system ? (
        <Card>
          <CardHead title="حالة النظام" subtitle="من الخادم مباشرة" />
          <div className="card-body grid grid-3">
            <Info icon={<Server size={16} />} label="وضع التشغيل" value={system.mode} />
            <Info icon={<Monitor size={16} />} label="مدة التشغيل" value={`${Math.round(system.uptimeSeconds / 60)} دقيقة`} />
            <Info icon={<ShieldCheck size={16} />} label="قاعدة البيانات" value={system.database} />
            <Info icon={<Server size={16} />} label="Node" value={system.node} />
            <Info icon={<Server size={16} />} label="محرك تيليغرام" value={`${system.telegramWorkers} بوت`} />
            <Info
              icon={<Server size={16} />}
              label="محرك واتساب"
              value={system.whatsapp.available ? `${system.whatsappSessions} جلسة` : 'Baileys غير متوفر'}
            />
          </div>
        </Card>
      ) : null}
    </>
  );
}

function Info({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="row" style={{ gap: 10, border: '1px solid var(--line)', borderRadius: 12, padding: 12 }}>
      <span style={{ color: 'var(--sky-600)' }}>{icon}</span>
      <div>
        <div className="tiny">{label}</div>
        <div style={{ fontWeight: 700, fontSize: 13 }}>{value}</div>
      </div>
    </div>
  );
}
