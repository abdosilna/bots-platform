import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, Trash2, Pencil, Image as ImageIcon, FileText, FileCode, Music, Video, FolderOpen, Download } from 'lucide-react';
import { api, formatBytes, formatDate } from '../lib/api';
import { Button, Card, CardHead, Badge, EmptyState, Field, Modal, toast } from '../components/ui';

function iconFor(kind: string) {
  if (kind === 'image') return <ImageIcon size={22} />;
  if (kind === 'video') return <Video size={22} />;
  if (kind === 'audio') return <Music size={22} />;
  if (kind === 'code') return <FileCode size={22} />;
  return <FileText size={22} />;
}

export default function FilesPage() {
  const [files, setFiles] = useState<any[]>([]);
  const [totalBytes, setTotalBytes] = useState(0);
  const [limits, setLimits] = useState<any>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<any | null>(null);
  const [newName, setNewName] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const [data, limitsData] = await Promise.all([api('/files'), api('/files/limits')]);
      setFiles(data.files);
      setTotalBytes(data.totalBytes);
      setLimits(limitsData);
    } catch (err: any) {
      setError(err.message);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const upload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setError(null);
    const form = new FormData();
    form.append('file', file);
    try {
      await api('/files', { method: 'POST', form });
      toast('تم رفع الملف', 'success');
      await load();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  };

  const rename = async (event: React.FormEvent) => {
    event.preventDefault();
    try {
      await api(`/files/${renaming.id}`, { method: 'PATCH', body: { name: newName } });
      setRenaming(null);
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  const remove = async (file: any) => {
    if (!window.confirm(`حذف الملف ${file.name}؟ سيُفصل عن الأوامر المرتبطة به.`)) return;
    try {
      await api(`/files/${file.id}`, { method: 'DELETE' });
      toast('تم حذف الملف', 'success');
      await load();
    } catch (err: any) {
      setError(err.message);
    }
  };

  return (
    <>
      {error ? <div className="alert alert-error">{error}</div> : null}

      <Card>
        <CardHead
          title="مدير الملفات"
          subtitle={`${files.length} ملفاً · ${formatBytes(totalBytes)}${limits ? ` · الحد لكل ملف ${formatBytes(limits.uploadMaxBytes)}` : ''}`}
          actions={
            <>
              <input ref={inputRef} type="file" onChange={upload} style={{ display: 'none' }} id="file-input" />
              <Button size="sm" loading={uploading} onClick={() => inputRef.current?.click()}>
                <Upload size={15} /> رفع ملف
              </Button>
            </>
          }
        />
        <div className="card-body">
          {files.length === 0 ? (
            <EmptyState
              title="لا ملفات بعد"
              hint="ارفع صوراً أو مقاطع أو مستندات أو ملفات برمجية، ثم اربطها بأوامر البوتات."
              icon={<FolderOpen size={22} />}
              action={
                <Button size="sm" onClick={() => inputRef.current?.click()}>
                  <Upload size={15} /> رفع أول ملف
                </Button>
              }
            />
          ) : (
            <div className="file-grid">
              {files.map((file) => (
                <div className="file-card" key={file.id}>
                  <div className="file-thumb">
                    {file.kind === 'image' ? <img src={file.url} alt={file.name} /> : iconFor(file.kind)}
                  </div>
                  <div className="file-meta">
                    <div style={{ fontWeight: 700, fontSize: 13, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={file.name}>
                      {file.name}
                    </div>
                    <div className="tiny">
                      {formatBytes(file.size)} · {formatDate(file.createdAt)}
                    </div>
                    <div className="row" style={{ gap: 6 }}>
                      <Badge tone={file.compatibility.telegram.ok ? 'green' : 'red'}>Telegram</Badge>
                      <Badge tone={file.compatibility.whatsapp.ok ? 'green' : 'red'}>WhatsApp</Badge>
                    </div>
                    <div className="row" style={{ gap: 6, marginTop: 4 }}>
                      <a className="btn btn-ghost btn-sm" href={file.url} target="_blank" rel="noreferrer">
                        <Download size={13} /> فتح
                      </a>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setRenaming(file);
                          setNewName(file.name);
                        }}
                      >
                        <Pencil size={13} />
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => remove(file)}>
                        <Trash2 size={13} />
                      </Button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>

      {limits ? (
        <Card>
          <CardHead title="حدود المنصات" subtitle="تُطبق عند ربط الملف بأمر، وليست مجرد إرشادات" />
          <div className="card-body grid grid-2">
            <div>
              <strong style={{ fontSize: 13 }}>Telegram Bot API</strong>
              <ul className="muted" style={{ paddingInlineStart: 18, marginTop: 6 }}>
                <li>صور: حتى {formatBytes(limits.telegram.photo)}</li>
                <li>مستندات: حتى {formatBytes(limits.telegram.document)}</li>
                <li>نص الرسالة: 4096 حرفاً (يُقسم تلقائياً)</li>
              </ul>
            </div>
            <div>
              <strong style={{ fontSize: 13 }}>WhatsApp</strong>
              <ul className="muted" style={{ paddingInlineStart: 18, marginTop: 6 }}>
                <li>صور: حتى {formatBytes(limits.whatsapp.image)}</li>
                <li>فيديو: حتى {formatBytes(limits.whatsapp.video)}</li>
                <li>صوت: حتى {formatBytes(limits.whatsapp.audio)}</li>
                <li>مستندات: حتى {formatBytes(limits.whatsapp.document)}</li>
              </ul>
            </div>
          </div>
        </Card>
      ) : null}

      {renaming ? (
        <Modal title="إعادة تسمية الملف" onClose={() => setRenaming(null)}>
          <form className="stack" id="rename-form" onSubmit={rename}>
            <Field label="الاسم الجديد">
              <input className="input" value={newName} onChange={(event) => setNewName(event.target.value)} required />
            </Field>
          </form>
          <div className="row" style={{ marginTop: 8 }}>
            <Button form="rename-form" type="submit">
              حفظ
            </Button>
            <Button variant="ghost" onClick={() => setRenaming(null)}>
              إلغاء
            </Button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
