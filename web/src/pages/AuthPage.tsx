import React, { useState } from 'react';
import { ShieldCheck, Zap, Boxes, Send, MessageCircle } from 'lucide-react';
import { api } from '../lib/api';
import { Button, Field, toast } from '../components/ui';

type Mode = 'login' | 'signup' | 'reset';

export default function AuthPage({ onAuth }: { onAuth: (data: { user: any; csrf: string }) => void }) {
  const [mode, setMode] = useState<Mode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [phone, setPhone] = useState('');
  const [resetToken, setResetToken] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (mode === 'signup') {
        const data = await api('/auth/signup', {
          method: 'POST',
          body: { email, password, displayName, phone: phone || undefined },
        });
        toast('تم إنشاء الحساب', 'success');
        onAuth(data);
      } else if (mode === 'login') {
        const data = await api('/auth/login', { method: 'POST', body: { email, password } });
        onAuth(data);
      } else if (resetToken) {
        await api('/auth/password/reset/confirm', { method: 'POST', body: { token: resetToken, password: newPassword } });
        setNotice('تم تغيير كلمة المرور. سجل الدخول الآن');
        setMode('login');
        setResetToken('');
        setNewPassword('');
      } else {
        const data = await api('/auth/password/reset/request', { method: 'POST', body: { email } });
        if (data.resetToken) {
          setResetToken(data.resetToken);
          setNotice('رمز الاستعادة جاهز أدناه (يُعاد هنا لأن الخادم محلي بدون بريد صادر)');
        } else {
          setNotice(data.message || 'إذا كان البريد مسجلاً فسيصلك رابط الاستعادة');
        }
      }
    } catch (err: any) {
      setError(err.message || 'حدث خطأ');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-wrap">
      <div className="auth-side">
        <div>
          <div className="row" style={{ gap: 10 }}>
            <div className="brand-mark" style={{ background: 'rgba(255,255,255,0.18)' }}>مِ</div>
            <div style={{ fontWeight: 800, fontSize: 18 }}>مِدار</div>
          </div>
          <h1 style={{ marginTop: 36 }}>
            منصة واحدة
            <br />
            لبوتات واتساب وتيليغرام
          </h1>
          <p>حساب مستقل لكل مستخدم، أوامر تتغير أثناء التشغيل، ولوحة تحكم بأرقام حقيقية من قاعدة البيانات.</p>
          <div className="auth-points">
            <div className="auth-point">
              <ShieldCheck size={18} />
              <span>عزل كامل للبيانات على مستوى الخادم وقاعدة البيانات، وتشفير للتوكنات وجلسات واتساب.</span>
            </div>
            <div className="auth-point">
              <Zap size={18} />
              <span>محرك أوامر ديناميكي: أضف أو عدّل أو احذف أمراً فيظهر أثره على البوت المتصل فوراً.</span>
            </div>
            <div className="auth-point">
              <Boxes size={18} />
              <span>تيليغرام عبر Bot API الرسمي، وواتساب عبر Baileys مع رمز اقتران أو QR.</span>
            </div>
          </div>
        </div>
        <div className="row" style={{ gap: 18, opacity: 0.9 }}>
          <span className="row" style={{ gap: 6 }}>
            <Send size={15} /> Telegram
          </span>
          <span className="row" style={{ gap: 6 }}>
            <MessageCircle size={15} /> WhatsApp
          </span>
        </div>
      </div>

      <div className="auth-main">
        <form className="auth-card" onSubmit={submit}>
          <div>
            <h2>{mode === 'login' ? 'تسجيل الدخول' : mode === 'signup' ? 'إنشاء حساب جديد' : 'استعادة كلمة المرور'}</h2>
            <p className="muted" style={{ marginTop: 6 }}>
              {mode === 'login'
                ? 'أدخل بريدك وكلمة المرور للمتابعة إلى لوحة التحكم.'
                : mode === 'signup'
                  ? 'حساب واحد لكل مستخدم، وبريد واحد لكل حساب.'
                  : 'أدخل بريدك لاستلام رمز الاستعادة.'}
            </p>
          </div>

          {error ? <div className="alert alert-error">{error}</div> : null}
          {notice ? <div className="alert alert-info">{notice}</div> : null}

          {mode === 'signup' ? (
            <>
              <Field label="الاسم">
                <input className="input" value={displayName} onChange={(event) => setDisplayName(event.target.value)} placeholder="اسمك الكامل" required />
              </Field>
              <Field label="البريد الإلكتروني">
                <input className="input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} placeholder="name@example.com" required dir="ltr" />
              </Field>
              <Field label="رقم الهاتف (اختياري)" hint="يُستخدم لمنع تكرار الحساب، ويُخزن كبصمة مشفرة فقط.">
                <input className="input" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+2126..." dir="ltr" />
              </Field>
              <Field label="كلمة المرور" hint="8 أحرف على الأقل">
                <input className="input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required minLength={8} />
              </Field>
            </>
          ) : null}

          {mode === 'login' ? (
            <>
              <Field label="البريد الإلكتروني">
                <input className="input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required dir="ltr" />
              </Field>
              <Field label="كلمة المرور">
                <input className="input" type="password" value={password} onChange={(event) => setPassword(event.target.value)} required />
              </Field>
            </>
          ) : null}

          {mode === 'reset' ? (
            <>
              {!resetToken ? (
                <Field label="البريد الإلكتروني">
                  <input className="input" type="email" value={email} onChange={(event) => setEmail(event.target.value)} required dir="ltr" />
                </Field>
              ) : (
                <>
                  <Field label="رمز الاستعادة">
                    <input className="input mono" value={resetToken} onChange={(event) => setResetToken(event.target.value)} dir="ltr" />
                  </Field>
                  <Field label="كلمة المرور الجديدة" hint="8 أحرف على الأقل">
                    <input className="input" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} required minLength={8} />
                  </Field>
                </>
              )}
            </>
          ) : null}

          <Button type="submit" loading={busy} className="btn-block">
            {mode === 'login' ? 'دخول' : mode === 'signup' ? 'إنشاء الحساب' : resetToken ? 'تغيير كلمة المرور' : 'إرسال رمز الاستعادة'}
          </Button>

          <div className="auth-switch">
            {mode === 'login' ? (
              <>
                <button type="button" onClick={() => { setMode('signup'); setError(null); }}>إنشاء حساب جديد</button>
                <span> · </span>
                <button type="button" onClick={() => { setMode('reset'); setError(null); }}>نسيت كلمة المرور</button>
              </>
            ) : (
              <button type="button" onClick={() => { setMode('login'); setError(null); setNotice(null); }}>العودة لتسجيل الدخول</button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
