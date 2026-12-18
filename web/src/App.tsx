import React, { useCallback, useEffect, useState } from 'react';
import {
  LayoutDashboard,
  Send,
  MessageCircle,
  Terminal,
  FolderOpen,
  ScrollText,
  Settings as SettingsIcon,
  LogOut,
  Menu,
  X,
  Loader2,
} from 'lucide-react';
import { api, setCsrf } from './lib/api';
import { Toaster, Button } from './components/ui';
import AuthPage from './pages/AuthPage';
import DashboardPage from './pages/DashboardPage';
import TelegramPage from './pages/TelegramPage';
import WhatsAppPage from './pages/WhatsAppPage';
import CommandsPage from './pages/CommandsPage';
import FilesPage from './pages/FilesPage';
import LogsPage from './pages/LogsPage';
import SettingsPage from './pages/SettingsPage';

const NAV = [
  { key: 'dashboard', label: 'لوحة التحكم', icon: LayoutDashboard, subtitle: 'نظرة شاملة على البوتات والرسائل والأداء' },
  { key: 'telegram', label: 'بوتات تيليغرام', icon: Send, subtitle: 'إضافة بوت بتوكن حقيقي وتشغيله' },
  { key: 'whatsapp', label: 'اتصالات واتساب', icon: MessageCircle, subtitle: 'ربط رقمك عبر رمز الاقتران أو QR' },
  { key: 'commands', label: 'الأوامر', icon: Terminal, subtitle: 'أوامر ديناميكية تعمل بدون إعادة تشغيل البوت' },
  { key: 'files', label: 'الملفات', icon: FolderOpen, subtitle: 'رفع الملفات وربطها بالأوامر' },
  { key: 'logs', label: 'السجل والأخطاء', icon: ScrollText, subtitle: 'الرسائل وتنفيذ الأوامر والاتصالات والأخطاء' },
  { key: 'settings', label: 'الحساب والإعدادات', icon: SettingsIcon, subtitle: 'الملف الشخصي والأمان والجلسات' },
];

export default function App() {
  const [session, setSession] = useState<{ user: any; csrf: string | null } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api('/auth/session')
      .then((data) => {
        setCsrf(data.csrf);
        setSession(data.user ? { user: data.user, csrf: data.csrf } : null);
      })
      .catch(() => setSession(null))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div style={{ display: 'grid', placeItems: 'center', height: '100vh', color: 'var(--ink-500)' }}>
        <Loader2 size={26} className="spin" />
      </div>
    );
  }

  if (!session?.user) {
    return (
      <>
        <AuthPage
          onAuth={(data) => {
            setCsrf(data.csrf);
            setSession({ user: data.user, csrf: data.csrf });
          }}
        />
        <Toaster />
      </>
    );
  }

  return <Shell user={session.user} onUser={(user) => setSession({ ...session, user })} />;
}

function Shell({ user, onUser }: { user: any; onUser: (user: any) => void }) {
  const [page, setPage] = useState(() => (window.location.hash || '#dashboard').replace('#', ''));
  const [open, setOpen] = useState(false);
  const [botRefreshKey, setBotRefreshKey] = useState(0);

  useEffect(() => {
    const handler = () => setPage((window.location.hash || '#dashboard').replace('#', ''));
    window.addEventListener('hashchange', handler);
    return () => window.removeEventListener('hashchange', handler);
  }, []);

  const go = (key: string) => {
    window.location.hash = key;
    setPage(key);
    setOpen(false);
  };

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' });
    } finally {
      window.location.reload();
    }
  }, []);

  const active = NAV.find((item) => item.key === page) || NAV[0];

  return (
    <div className="shell">
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand">
          <div className="brand-mark">مِ</div>
          <div>
            <div className="brand-name">مِدار</div>
            <div className="brand-sub">إدارة بوتات واتساب وتيليغرام</div>
          </div>
          <button className="icon-btn menu-toggle" style={{ marginInlineStart: 'auto' }} onClick={() => setOpen(false)} aria-label="إغلاق">
            <X size={16} />
          </button>
        </div>

        <nav className="nav">
          {NAV.map((item) => {
            const Icon = item.icon;
            return (
              <button key={item.key} className={`nav-item ${item.key === active.key ? 'active' : ''}`} onClick={() => go(item.key)}>
                <Icon size={17} />
                <span>{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="sidebar-foot">
          <div className="user-chip">
            <div className="avatar">{(user.display_name || user.email || '؟').slice(0, 1)}</div>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontWeight: 700, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.display_name}</div>
              <div className="tiny" style={{ direction: 'ltr', textAlign: 'right' }}>{user.email}</div>
            </div>
          </div>
          <Button variant="ghost" size="sm" onClick={logout}>
            <LogOut size={15} /> تسجيل الخروج
          </Button>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <div className="row" style={{ gap: 12 }}>
            <button className="icon-btn menu-toggle" onClick={() => setOpen(true)} aria-label="القائمة">
              <Menu size={17} />
            </button>
            <div>
              <h1>{active.label}</h1>
              <div className="topbar-sub">{active.subtitle}</div>
            </div>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <span className="badge badge-green">
              <i className="dot" /> الخدمة تعمل
            </span>
          </div>
        </header>

        <div className="content">
          {page === 'dashboard' && <DashboardPage />}
          {page === 'telegram' && <TelegramPage onChanged={() => setBotRefreshKey((key) => key + 1)} />}
          {page === 'whatsapp' && <WhatsAppPage onChanged={() => setBotRefreshKey((key) => key + 1)} />}
          {page === 'commands' && <CommandsPage botRefreshKey={botRefreshKey} />}
          {page === 'files' && <FilesPage />}
          {page === 'logs' && <LogsPage />}
          {page === 'settings' && <SettingsPage user={user} onUser={onUser} />}
        </div>
      </div>
    </div>
  );
}
