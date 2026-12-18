import React, { useEffect, useState } from 'react';
import {
  Bot,
  Send,
  MessageCircle,
  Terminal,
  FolderOpen,
  Activity,
  Gauge,
  Users,
  CheckCircle2,
  AlertTriangle,
  Cpu,
  Database,
} from 'lucide-react';
import { api, formatBytes, formatDate } from '../lib/api';
import { Card, CardHead, Stat, HourlyChart, EmptyState } from '../components/ui';

export default function DashboardPage() {
  const [stats, setStats] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let socket: WebSocket | null = null;
    let timer: any;
    const load = () =>
      api('/dashboard')
        .then((data) => setStats(data))
        .catch((err) => setError(err.message));
    load();
    timer = setInterval(load, 15000);
    try {
      socket = new WebSocket(`${window.location.protocol === 'https:' ? 'wss' : 'ws'}://${window.location.host}/ws`);
      socket.onmessage = (event) => {
        try {
          const message = JSON.parse(event.data);
          if (message.type === 'stats') setStats(message.data);
        } catch {
          /* ignore */
        }
      };
    } catch {
      /* websocket is an enhancement; polling covers it */
    }
    return () => {
      clearInterval(timer);
      socket?.close();
    };
  }, []);

  if (error) return <div className="alert alert-error">{error}</div>;
  if (!stats) return <div className="muted">جارٍ تحميل الأرقام من قاعدة البيانات…</div>;

  return (
    <>
      <div className="grid grid-4">
        <Stat label="إجمالي البوتات" value={stats.bots.total} icon={<Bot size={17} />} footnote={`تيليغرام ${stats.bots.telegram} · واتساب ${stats.bots.whatsapp}`} />
        <Stat label="الاتصالات النشطة" value={stats.bots.connected} icon={<Activity size={17} />} tone="violet" footnote="بوتات متصلة الآن" />
        <Stat label="الرسائل المرسلة" value={stats.messages.sent} icon={<Send size={17} />} footnote={`فاشلة ${stats.messages.failed}`} />
        <Stat label="الرسائل المستقبلة" value={stats.messages.received} icon={<MessageCircle size={17} />} tone="violet" footnote={`محادثات ${stats.messages.uniqueChats}`} />
      </div>

      <div className="grid grid-4">
        <Stat label="الأوامر المنشأة" value={stats.commands.total} icon={<Terminal size={17} />} footnote={`نشطة ${stats.commands.active}`} />
        <Stat label="تنفيذات الأوامر" value={stats.commands.executions} icon={<CheckCircle2 size={17} />} tone="violet" footnote={`نجحت ${stats.commands.success} · فشلت ${stats.commands.failed}`} />
        <Stat label="الملفات المرفوعة" value={stats.files.total} icon={<FolderOpen size={17} />} footnote={formatBytes(stats.files.bytes)} />
        <Stat label="مستخدمون متفاعلون" value={stats.messages.uniqueChats} icon={<Users size={17} />} tone="violet" footnote="محادثات فريدة مع البوتات" />
      </div>

      <div className="grid grid-2">
        <Card>
          <CardHead title="حركة الرسائل" subtitle="آخر 12 ساعة، من جدول الرسائل مباشرة" actions={<span className="badge badge-sky">{stats.messages.perMinute} رسالة/دقيقة</span>} />
          <div className="card-body">
            {stats.series.hourly.some((point: any) => point.incoming || point.outgoing) ? (
              <HourlyChart series={stats.series.hourly} />
            ) : (
              <EmptyState title="لا رسائل بعد" hint="أضف بوتاً وأرسل له أمراً ليبدأ السجل بالامتلاء" icon={<Activity size={22} />} />
            )}
          </div>
        </Card>

        <Card>
          <CardHead title="مراقبة الأداء" subtitle="مقاييس محسوبة من التنفيذات الحقيقية" />
          <div className="card-body stack">
            <Metric label="متوسط زمن معالجة الأمر" value={`${stats.performance.avgLatencyMs} مللي ثانية`} icon={<Gauge size={16} />} />
            <Metric label="نسبة نجاح الأوامر" value={`${stats.performance.successRate}%`} icon={<CheckCircle2 size={16} />} />
            <Metric label="معدل الأخطاء" value={`${stats.performance.errorRate}%`} icon={<AlertTriangle size={16} />} />
            <Metric label="رسائل في آخر دقيقة" value={stats.messages.lastMinute} icon={<Send size={16} />} />
            <Metric label="أخطاء آخر ساعة" value={stats.performance.errorsLastHour} icon={<AlertTriangle size={16} />} />
            <Metric label="استهلاك الذاكرة" value={`${stats.resources.memoryMb} ميغابايت`} icon={<Cpu size={16} />} />
          </div>
        </Card>
      </div>

      <Card>
        <CardHead title="حالة الخدمات" subtitle={`آخر تحديث ${formatDate(stats.generatedAt)}`} />
        <div className="card-body grid grid-3">
          <Service name="قاعدة البيانات" ok value={stats.services.database} icon={<Database size={16} />} />
          <Service
            name="محرك تيليغرام"
            ok={stats.services.telegramRuntime.active > 0}
            value={stats.services.telegramRuntime.active ? `${stats.services.telegramRuntime.active} بوت يعمل` : 'لا بوتات تعمل'}
            icon={<Send size={16} />}
          />
          <Service
            name="محرك واتساب"
            ok={stats.services.whatsappRuntime.available}
            value={
              !stats.services.whatsappRuntime.available
                ? 'Baileys غير متوفر'
                : stats.services.whatsappRuntime.active
                  ? `${stats.services.whatsappRuntime.active} جلسة`
                  : 'جاهز، لا جلسات'
            }
            icon={<MessageCircle size={16} />}
          />
        </div>
      </Card>
    </>
  );
}

function Metric({ label, value, icon }: { label: string; value: React.ReactNode; icon: React.ReactNode }) {
  return (
    <div className="row-between" style={{ paddingBottom: 10, borderBottom: '1px solid var(--line)' }}>
      <span className="row" style={{ gap: 8, color: 'var(--ink-700)' }}>
        <span style={{ color: 'var(--sky-600)' }}>{icon}</span>
        {label}
      </span>
      <strong style={{ fontSize: 14 }}>{value}</strong>
    </div>
  );
}

function Service({ name, value, ok, icon }: { name: string; value: string; ok: boolean; icon: React.ReactNode }) {
  return (
    <div className="row-between" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 12 }}>
      <span className="row" style={{ gap: 8 }}>
        <span style={{ color: ok ? 'var(--green)' : 'var(--amber)' }}>{icon}</span>
        <div>
          <div style={{ fontWeight: 700, fontSize: 13 }}>{name}</div>
          <div className="tiny">{value}</div>
        </div>
      </span>
      <span className={`badge ${ok ? 'badge-green' : 'badge-amber'}`}>
        <i className="dot" /> {ok ? 'يعمل' : 'متوقف'}
      </span>
    </div>
  );
}
