import React, { useEffect, useState } from 'react';
import { X, Loader2, Inbox } from 'lucide-react';

/* ------------------------------------------------------------------ toasts */

type ToastTone = 'info' | 'error' | 'success';
type ToastItem = { id: number; text: string; tone: ToastTone };

const listeners = new Set<(item: ToastItem) => void>();
let counter = 0;

export function toast(text: string, tone: ToastTone = 'info') {
  const item = { id: ++counter, text, tone };
  listeners.forEach((listener) => listener(item));
}

export function Toaster() {
  const [items, setItems] = useState<ToastItem[]>([]);
  useEffect(() => {
    const listener = (item: ToastItem) => {
      setItems((current) => [...current, item]);
      setTimeout(() => setItems((current) => current.filter((entry) => entry.id !== item.id)), 4200);
    };
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
  return (
    <div className="toast-stack">
      {items.map((item) => (
        <div key={item.id} className={`toast ${item.tone}`}>
          {item.text}
        </div>
      ))}
    </div>
  );
}

/* ----------------------------------------------------------------- buttons */

type ButtonProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'violet' | 'ghost' | 'danger';
  size?: 'sm' | 'md';
  loading?: boolean;
};

export function Button({ variant = 'primary', size = 'md', loading, children, className = '', ...rest }: ButtonProps) {
  return (
    <button
      className={`btn btn-${variant} ${size === 'sm' ? 'btn-sm' : ''} ${className}`}
      disabled={rest.disabled || loading}
      {...rest}
    >
      {loading ? <Loader2 size={15} className="spin" /> : null}
      {children}
    </button>
  );
}

/* ------------------------------------------------------------------ fields */

export function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="field">
      <span className="label">{label}</span>
      {children}
      {hint ? <span className="hint">{hint}</span> : null}
    </label>
  );
}

export function Badge({
  tone = 'grey',
  children,
  dot,
}: {
  tone?: 'green' | 'amber' | 'red' | 'sky' | 'violet' | 'grey';
  children: React.ReactNode;
  dot?: boolean;
}) {
  return (
    <span className={`badge badge-${tone}`}>
      {dot ? <i className="dot" /> : null}
      {children}
    </span>
  );
}

export function statusTone(status: string): 'green' | 'amber' | 'red' | 'sky' | 'grey' {
  if (status === 'connected') return 'green';
  if (status === 'awaiting_pairing' || status === 'connecting') return 'amber';
  if (status === 'error') return 'red';
  if (status === 'inactive' || status === 'disconnected') return 'grey';
  return 'sky';
}

export function statusLabel(status: string): string {
  const map: Record<string, string> = {
    connected: 'متصل',
    connecting: 'جاري الاتصال',
    awaiting_pairing: 'في انتظار الاقتران',
    disconnected: 'انقطع الاتصال',
    error: 'خطأ في الاتصال',
    inactive: 'متوقف',
  };
  return map[status] || status;
}

/* ------------------------------------------------------------------- cards */

export function Card({ children, className = '' }: { children: React.ReactNode; className?: string }) {
  return <section className={`card ${className}`}>{children}</section>;
}

export function CardHead({ title, subtitle, actions }: { title: string; subtitle?: string; actions?: React.ReactNode }) {
  return (
    <div className="card-head">
      <div>
        <h3>{title}</h3>
        {subtitle ? <p>{subtitle}</p> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </div>
  );
}

export function Stat({
  label,
  value,
  icon,
  tone = 'sky',
  footnote,
}: {
  label: string;
  value: React.ReactNode;
  icon: React.ReactNode;
  tone?: 'sky' | 'violet';
  footnote?: string;
}) {
  return (
    <div className="stat">
      <div className="stat-top">
        <span className="stat-label">{label}</span>
        <span className={`stat-icon ${tone === 'violet' ? 'violet' : ''}`}>{icon}</span>
      </div>
      <div className="stat-value">{value}</div>
      {footnote ? <div className="tiny">{footnote}</div> : null}
    </div>
  );
}

export function EmptyState({ title, hint, action, icon }: { title: string; hint?: string; action?: React.ReactNode; icon?: React.ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">{icon || <Inbox size={22} />}</div>
      <strong>{title}</strong>
      {hint ? <span className="muted">{hint}</span> : null}
      {action}
    </div>
  );
}

/* ------------------------------------------------------------------- modal */

export function Modal({
  title,
  children,
  footer,
  onClose,
  wide,
}: {
  title: string;
  children: React.ReactNode;
  footer?: React.ReactNode;
  onClose: () => void;
  wide?: boolean;
}) {
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onClose]);

  return (
    <div className="overlay" onMouseDown={(event) => event.target === event.currentTarget && onClose()}>
      <div className="modal" style={wide ? { maxWidth: 760 } : undefined} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h3>{title}</h3>
          <button className="icon-btn" onClick={onClose} aria-label="إغلاق">
            <X size={16} />
          </button>
        </div>
        <div className="modal-body">{children}</div>
        {footer ? <div className="modal-foot">{footer}</div> : null}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ charts */

export function HourlyChart({ series }: { series: Array<{ hour: string; incoming: number; outgoing: number }> }) {
  const max = Math.max(1, ...series.map((point) => Math.max(point.incoming, point.outgoing)));
  return (
    <div>
      <div className="chart">
        {series.map((point) => (
          <div className="chart-col" key={point.hour}>
            <div className="chart-bars">
              <div className="chart-bar in" style={{ height: `${(point.incoming / max) * 100}%` }} title={`وارد ${point.incoming}`} />
              <div className="chart-bar out" style={{ height: `${(point.outgoing / max) * 100}%` }} title={`صادر ${point.outgoing}`} />
            </div>
            <span className="chart-label">{point.hour}</span>
          </div>
        ))}
      </div>
      <div className="legend" style={{ marginTop: 12 }}>
        <span>
          <i style={{ background: 'var(--sky-500)' }} /> رسائل واردة
        </span>
        <span>
          <i style={{ background: 'var(--violet-500)' }} /> رسائل صادرة
        </span>
      </div>
    </div>
  );
}
