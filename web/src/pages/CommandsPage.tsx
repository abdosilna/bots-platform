import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, Eye, Terminal, Search, Zap, FileText, ShieldCheck } from 'lucide-react';
import { api, formatDate } from '../lib/api';
import { Button, Card, CardHead, Badge, EmptyState, Field, Modal, toast } from '../components/ui';

const RESPONSE_TYPES = [
  ['text', 'نص'],
  ['auto', 'رد تلقائي (كلمة مفتاحية)'],
  ['image', 'صورة'],
  ['file', 'ملف'],
  ['video', 'فيديو'],
  ['audio', 'صوت'],
  ['link', 'رابط'],
  ['template', 'قالب بمتغيرات'],
  ['multi', 'استجابات متعددة'],
];

const PLATFORMS = [
  ['both', 'كلتا المنصتين'],
  ['telegram', 'تيليغرام'],
  ['whatsapp', 'واتساب'],
];

const EMPTY_FORM = {
  trigger: '',
  description: '',
  platform: 'both',
  botScope: '*',
  responseType: 'text',
  content: '',
  variants: [] as Array<{ type: string; content: string }>,
  permissions: 'everyone',
  fileId: '',
  priority: 0,
  enabled: true,
};

export default function CommandsPage({ botRefreshKey }: { botRefreshKey?: number }) {
  const [commands, setCommands] = useState<any[]>([]);
  const [bots, setBots] = useState<any[]>([]);
  const [files, setFiles] = useState<any[]>([]);
  const [query, setQuery] = useState('');
  const [platform, setPlatform] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<any | null>(null);
  const [form, setForm] = useState<any>({ ...EMPTY_FORM });
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<any | null>(null);

  const load = useCallback(async () => {
    try {
      const [commandData, telegram, whatsapp, fileData] = await Promise.all([
        api(`/commands?platform=${platform}${query ? `&q=${encodeURIComponent(query)}` : ''}`),
        api('/telegram/bots'),
        api('/whatsapp/connections'),
        api('/files'),
      ]);
      setCommands(commandData.commands);
      setBots([
        ...telegram.bots.map((bot: any) => ({ id: bot.id, label: `تيليغرام · ${bot.name}` })),
        ...whatsapp.connections.map((connection: any) => ({ id: connection.botId, label: `واتساب · +${connection.phone}` })),
      ]);
      setFiles(fileData.files);
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [platform, query]);

  useEffect(() => {
    void load();
  }, [load, botRefreshKey]);

  const openNew = () => {
    setEditing({ id: null });
    setForm({ ...EMPTY_FORM });
  };

  const openEdit = (command: any) => {
    setEditing(command);
    setForm({
      trigger: command.trigger,
      description: command.description || '',
      platform: command.platform,
      botScope: command.botScope,
      responseType: command.responseType,
      content: command.content,
      variants: command.variants || [],
      permissions: command.permissions,
      fileId: command.fileId || '',
      priority: command.priority,
      enabled: command.enabled,
    });
  };

  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const payload: any = {
      trigger: form.trigger,
      description: form.description,
      platform: form.platform,
      botScope: form.botScope,
      responseType: form.responseType,
      content: form.content,
      permissions: form.permissions,
      fileId: form.fileId || null,
      priority: Number(form.priority) || 0,
      enabled: form.enabled,
      variants: form.responseType === 'multi' ? form.variants : undefined,
    };
    try {
      if (editing.id) {
        await api(`/commands/${editing.id}`, { method: 'PATCH', body: payload });
        toast('تم تحديث الأمر. التغيير يطبق على البوت المتصل دون إعادة تشغيل', 'success');
      } else {
        await api('/commands', { method: 'POST', body: payload });
        toast('تم إنشاء الأمر. يعمل مباشرة على البوت المتصل', 'success');
      }
      setEditing(null);
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  };

  const toggle = async (command: any) => {
    try {
      await api(`/commands/${command.id}/toggle`, { method: 'POST' });
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const remove = async (command: any) => {
    if (!window.confirm(`حذف الأمر /${command.trigger}؟`)) return;
    try {
      await api(`/commands/${command.id}`, { method: 'DELETE' });
      toast('تم حذف الأمر', 'success');
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const runPreview = async (command: any) => {
    try {
      const data = await api(`/commands/${command.id}/preview`, { method: 'POST', body: {} });
      setPreview({ ...data.preview, command });
    } catch (err: any) {
      setError(err.message);
    }
  };

  const botLabel = useMemo(() => {
    const map = new Map(bots.map((bot) => [bot.id, bot.label]));
    return (scope: string) => (scope === '*' ? 'كل البوتات' : map.get(scope) || 'بوت محذوف');
  }, [bots]);

  return (
    <>
      {error ? <div className="alert alert-error">{error}</div> : null}

      <div className="alert alert-info">
        <Zap size={16} />
        <span>
          محرك الأوامر يقرأ من قاعدة البيانات عند كل رسالة، مع نسخة مخزنة ومؤشر إصدار. أي إضافة أو تعديل أو حذف أو تعطيل يظهر أثره على البوت
          المتصل من غير إعادة تشغيل.
        </span>
      </div>

      <Card>
        <CardHead
          title="الأوامر"
          subtitle={`${commands.length} أمراً${commands.filter((command) => command.enabled).length ? ` · ${commands.filter((command) => command.enabled).length} نشط` : ''}`}
          actions={
            <>
              <div className="row" style={{ gap: 8 }}>
                <div className="row" style={{ gap: 6, border: '1px solid var(--line-strong)', borderRadius: 10, padding: '0 10px', background: '#fff' }}>
                  <Search size={15} color="var(--ink-400)" />
                  <input
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                    placeholder="ابحث في الأوامر"
                    style={{ border: 0, outline: 'none', padding: '9px 0', fontSize: 13, background: 'transparent', width: 160 }}
                  />
                </div>
                <select className="select" style={{ width: 140 }} value={platform} onChange={(event) => setPlatform(event.target.value)}>
                  <option value="all">كل المنصات</option>
                  <option value="telegram">تيليغرام</option>
                  <option value="whatsapp">واتساب</option>
                </select>
              </div>
              <Button size="sm" onClick={openNew}>
                <Plus size={15} /> أمر جديد
              </Button>
            </>
          }
        />
        <div className="card-body">
          {loading ? (
            <div className="muted">جارٍ التحميل…</div>
          ) : commands.length === 0 ? (
            <EmptyState
              title="لا أوامر بعد"
              hint="أنشئ أمراً مثل /start مع نص ترحيبي، وسيعمل فوراً على البوتات المتصلة."
              icon={<Terminal size={22} />}
              action={
                <Button size="sm" onClick={openNew}>
                  <Plus size={15} /> إنشاء أمر
                </Button>
              }
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>الأمر</th>
                    <th>المنصة</th>
                    <th>النطاق</th>
                    <th>النوع</th>
                    <th>الصلاحية</th>
                    <th>الإصدار</th>
                    <th>الحالة</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {commands.map((command) => (
                    <tr key={command.id}>
                      <td>
                        <div className="mono" style={{ fontWeight: 700 }}>/{command.trigger}</div>
                        <div className="tiny" style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {command.description || command.content.slice(0, 60) || '—'}
                        </div>
                      </td>
                      <td>
                        <Badge tone={command.platform === 'both' ? 'violet' : 'sky'}>
                          {command.platform === 'both' ? 'الاثنان' : command.platform === 'telegram' ? 'تيليغرام' : 'واتساب'}
                        </Badge>
                      </td>
                      <td className="tiny">{botLabel(command.botScope)}</td>
                      <td className="tiny">{RESPONSE_TYPES.find(([key]) => key === command.responseType)?.[1] || command.responseType}</td>
                      <td className="tiny">{command.permissions === 'owner' ? 'المالك فقط' : 'الجميع'}</td>
                      <td className="tiny mono">v{command.version}</td>
                      <td>
                        <button
                          className="badge badge-green"
                          style={{ cursor: 'pointer', background: command.enabled ? 'var(--green-bg)' : '#f1f5f9', color: command.enabled ? '#047857' : 'var(--ink-500)', borderColor: command.enabled ? '#a7f3d0' : 'var(--line)' }}
                          onClick={() => toggle(command)}
                          title="تبديل التفعيل"
                        >
                          <i className="dot" /> {command.enabled ? 'نشط' : 'معطل'}
                        </button>
                      </td>
                      <td>
                        <div className="row" style={{ gap: 6, justifyContent: 'flex-end' }}>
                          <Button size="sm" variant="ghost" onClick={() => runPreview(command)} title="معاينة">
                            <Eye size={14} />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => openEdit(command)} title="تعديل">
                            <Pencil size={14} />
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => remove(command)} title="حذف">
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

      {editing ? (
        <Modal title={editing.id ? `تعديل الأمر /${editing.trigger}` : 'أمر جديد'} onClose={() => setEditing(null)} wide>
          <form className="stack" id="command-form" onSubmit={save}>
            <div className="grid grid-2">
              <Field label="اسم الأمر" hint="بدون الشرطة المائلة. مثال: start">
                <input className="input mono" value={form.trigger} onChange={(event) => setForm({ ...form, trigger: event.target.value })} placeholder="start" required />
              </Field>
              <Field label="وصف قصير">
                <input className="input" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="رسالة ترحيب" />
              </Field>
              <Field label="المنصة المستهدفة">
                <select className="select" value={form.platform} onChange={(event) => setForm({ ...form, platform: event.target.value })}>
                  {PLATFORMS.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="نطاق البوت">
                <select className="select" value={form.botScope} onChange={(event) => setForm({ ...form, botScope: event.target.value })}>
                  <option value="*">كل بوتاتي</option>
                  {bots.map((bot) => (
                    <option key={bot.id} value={bot.id}>
                      {bot.label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="نوع الأمر">
                <select className="select" value={form.responseType} onChange={(event) => setForm({ ...form, responseType: event.target.value })}>
                  {RESPONSE_TYPES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="الصلاحيات">
                <select className="select" value={form.permissions} onChange={(event) => setForm({ ...form, permissions: event.target.value })}>
                  <option value="everyone">الجميع</option>
                  <option value="owner">المالك فقط</option>
                </select>
              </Field>
            </div>

            {form.responseType === 'multi' ? (
              <div className="stack">
                <span className="label">الاستجابات المتعددة (تتبدل بالترتيب)</span>
                {form.variants.map((variant: any, index: number) => (
                  <div className="row" key={index} style={{ alignItems: 'flex-start' }}>
                    <select
                      className="select"
                      style={{ width: 130 }}
                      value={variant.type}
                      onChange={(event) => {
                        const next = [...form.variants];
                        next[index] = { ...next[index], type: event.target.value };
                        setForm({ ...form, variants: next });
                      }}
                    >
                      <option value="text">نص</option>
                      <option value="link">رابط</option>
                      <option value="template">قالب</option>
                    </select>
                    <textarea
                      className="textarea"
                      style={{ minHeight: 64, flex: 1 }}
                      value={variant.content}
                      onChange={(event) => {
                        const next = [...form.variants];
                        next[index] = { ...next[index], content: event.target.value };
                        setForm({ ...form, variants: next });
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="danger"
                      onClick={() => setForm({ ...form, variants: form.variants.filter((_: any, i: number) => i !== index) })}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </div>
                ))}
                <Button type="button" size="sm" variant="ghost" onClick={() => setForm({ ...form, variants: [...form.variants, { type: 'text', content: '' }] })}>
                  <Plus size={14} /> إضافة استجابة
                </Button>
              </div>
            ) : null}

            <Field
              label="محتوى الاستجابة"
              hint="متغيرات متاحة: {{name}} {{first_name}} {{chat_id}} {{bot}} {{platform}} {{date}} {{time}} {{args}}"
            >
              <textarea
                className="textarea"
                value={form.content}
                onChange={(event) => setForm({ ...form, content: event.target.value })}
                placeholder="مرحباً {{first_name}}، أرسل /help لرؤية الأوامر المتاحة."
              />
            </Field>

            <div className="grid grid-2">
              <Field label="ملف مرفق (اختياري)" hint="يُرسل مع الرد حسب نوع الأمر وحدود المنصة">
                <select className="select" value={form.fileId} onChange={(event) => setForm({ ...form, fileId: event.target.value })}>
                  <option value="">بدون ملف</option>
                  {files.map((file) => (
                    <option key={file.id} value={file.id}>
                      {file.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="الأولوية" hint="الأعلى يُطابق أولاً عند تداخل الأسماء">
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={100}
                  value={form.priority}
                  onChange={(event) => setForm({ ...form, priority: Number(event.target.value) })}
                />
              </Field>
            </div>

            <label className="checkbox">
              <input type="checkbox" checked={form.enabled} onChange={(event) => setForm({ ...form, enabled: event.target.checked })} />
              مفعّل من الآن
            </label>

            <div className="alert alert-info">
              <ShieldCheck size={16} />
              <span>الأوامر معزولة لكل مستخدم ولكل بوت: لا يمكن لبوت أن ينفذ أمر بوت آخر، والتكرار على نفس النطاق مرفوض.</span>
            </div>
          </form>
          <div className="row" style={{ marginTop: 8 }}>
            <Button form="command-form" type="submit" loading={busy}>
              {editing.id ? 'حفظ التعديلات' : 'إنشاء الأمر'}
            </Button>
            <Button variant="ghost" onClick={() => setEditing(null)}>
              إلغاء
            </Button>
          </div>
        </Modal>
      ) : null}

      {preview ? (
        <Modal title={`معاينة /${preview.command.trigger}`} onClose={() => setPreview(null)}>
          <p className="muted">هكذا سيصل الرد (بدون إرسال فعلي):</p>
          <div className="card" style={{ padding: 14, background: 'var(--sky-50)' }}>
            <div className="tiny" style={{ marginBottom: 6 }}>
              <FileText size={13} style={{ verticalAlign: -2 }} /> {preview.type}
              {preview.hasFile ? ' · مع ملف مرفق' : ''}
            </div>
            <div style={{ whiteSpace: 'pre-wrap' }}>{preview.text || '(فارغ)'}</div>
          </div>
          <div className="tiny">آخر تحديث للأمر: {formatDate(preview.command.updatedAt)}</div>
        </Modal>
      ) : null}
    </>
  );
}
