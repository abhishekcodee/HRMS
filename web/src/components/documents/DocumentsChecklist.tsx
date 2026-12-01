import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Eye, FilePlus2, RotateCcw, Send, Trash2, Upload, XCircle } from 'lucide-react';
import { Badge, Button, Input, Modal, Select, useToast } from '../ui';
import { safeFetchJson } from '../../utils/safeFetch';

/**
 * An employee's documents checklist (Frappe-style Employee Document): what HR needs from the
 * employee, what is in review, and what is on file. Used on "My documents" and by HR for anyone.
 */
export type DocStatus = 'Missing' | 'Pending' | 'Submitted' | 'Verified' | 'Rejected';
export interface ChecklistDoc {
  id?: string;
  documentTypeId: string;
  documentType: string;
  isRequired: boolean;
  hasNumber: boolean;
  hasExpiry: boolean;
  status: DocStatus;
  documentNumber: string | null;
  expiryDate: string | null;
  dueDate: string | null;
  remarks?: string | null;
  verifiedOn: string | null;
  hasFile: boolean;
  fileSize?: string | null;
  expiry: 'expired' | 'expiring' | 'valid' | null;
}
export interface DocTypeInfo { id: string; name: string; isRequired: boolean; hasNumber: boolean; hasExpiry: boolean; description?: string | null }
interface Checklist {
  employee: { id: string; name: string; code: string };
  documents: ChecklistDoc[];
  other: { id: string; title: string; category: string; fileSize: string; uploadedAt: string; hasFile: boolean }[];
  summary: { counts: Record<DocStatus, number>; due: number; inReview: number; expired: number; expiring: number };
  types: DocTypeInfo[];
  canManage: boolean;
}

export const STATUS_UI: Record<DocStatus, { label: string; variant: 'neutral' | 'warning' | 'info' | 'success' | 'error' }> = {
  Missing: { label: 'Required', variant: 'neutral' },
  Pending: { label: 'Pending', variant: 'warning' },
  Submitted: { label: 'In review', variant: 'info' },
  Verified: { label: 'On file', variant: 'success' },
  Rejected: { label: 'Rejected', variant: 'error' },
};

export const fmtDate = (d?: string | null) =>
  d ? new Date(`${String(d).slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '';

export async function docApi<T = any>(path: string, method = 'GET', body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const r = await safeFetchJson<{ success: boolean; data: T; error?: { message?: string } }>(`/api/v1/employee-documents${path}`, {
    method,
    ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });
  if (r.ok && r.data?.success) return { ok: true, data: r.data.data };
  return { ok: false, error: r.data?.error?.message || r.error || 'Request failed.' };
}

/** Opens a stored file in a new tab with the login token (the tab is opened inside the click so pop-up blockers allow it). */
export async function viewDocumentFile(rowId: string, onError: (msg: string) => void) {
  const tab = window.open('', '_blank');
  try {
    const token = localStorage.getItem('hrms_token') || localStorage.getItem('token');
    const tenant = localStorage.getItem('hrms_active_tenant_id');
    const res = await fetch(`/api/v1/documents/${rowId}/download?inline=1`, {
      headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(tenant ? { 'x-tenant-id': tenant } : {}) },
    });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      throw new Error(j?.error?.message || 'The file could not be opened.');
    }
    const url = URL.createObjectURL(await res.blob());
    if (tab) tab.location.href = url;
    else window.location.href = url;
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  } catch (err: any) {
    tab?.close();
    onError(err.message || 'The file could not be opened.');
  }
}

type Dialog =
  | { kind: 'upload'; doc: ChecklistDoc }
  | { kind: 'review'; doc: ChecklistDoc }
  | { kind: 'request'; typeId?: string }
  | null;

export const DocumentsChecklist: React.FC<{ employeeId?: string; onChanged?: () => void; compact?: boolean }> = ({ employeeId, onChanged, compact }) => {
  const { showToast } = useToast();
  const [data, setData] = useState<Checklist | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const [busy, setBusy] = useState(false);
  // dialog fields
  const [file, setFile] = useState<File | null>(null);
  const [number, setNumber] = useState('');
  const [expiry, setExpiry] = useState('');
  const [remarks, setRemarks] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [typeId, setTypeId] = useState('');

  const load = useCallback(async () => {
    const r = await docApi<Checklist>(employeeId ? `/employee/${employeeId}` : '/mine');
    if (r.ok) {
      setData(r.data);
      setError(null);
    } else setError(r.error);
  }, [employeeId]);
  useEffect(() => {
    load();
  }, [load]);

  const open = (d: Dialog) => {
    setFile(null);
    setRemarks('');
    setDueDate('');
    if (d?.kind === 'upload') {
      setNumber(d.doc.documentNumber || '');
      setExpiry(d.doc.expiryDate || '');
    }
    if (d?.kind === 'request') setTypeId(d.typeId || '');
    setDialog(d);
  };

  const done = (next: Checklist, msg: string) => {
    setData({ ...next, canManage: data?.canManage ?? false });
    setDialog(null);
    showToast(msg, 'success');
    onChanged?.();
  };

  const manage = !!data?.canManage;
  const who = manage ? { employeeId: data!.employee.id } : {};

  const submitUpload = async () => {
    if (dialog?.kind !== 'upload' || !file) return;
    const fd = new FormData();
    fd.append('file', file);
    fd.append('documentTypeId', dialog.doc.documentTypeId);
    if (dialog.doc.hasNumber) fd.append('documentNumber', number);
    if (dialog.doc.hasExpiry && expiry) fd.append('expiryDate', expiry);
    if (manage) fd.append('employeeId', data!.employee.id);
    setBusy(true);
    const r = await docApi<Checklist>('/upload', 'POST', fd);
    setBusy(false);
    if (r.ok) done(r.data, manage ? `${dialog.doc.documentType} is on file.` : `${dialog.doc.documentType} sent to HR for review.`);
    else showToast(r.error, 'error');
  };

  const review = async (status: 'Verified' | 'Rejected') => {
    if (dialog?.kind !== 'review') return;
    setBusy(true);
    const r = await docApi<Checklist>('/review', 'POST', { ...who, documentTypeId: dialog.doc.documentTypeId, status, remarks });
    setBusy(false);
    if (r.ok) done(r.data, status === 'Verified' ? `${dialog.doc.documentType} verified.` : `${dialog.doc.documentType} sent back.`);
    else showToast(r.error, 'error');
  };

  const request = async () => {
    if (!typeId) return;
    setBusy(true);
    const r = await docApi<Checklist>('/request', 'POST', { ...who, documentTypeId: typeId, dueDate: dueDate || undefined });
    setBusy(false);
    if (r.ok) done(r.data, 'Request sent. They have been notified.');
    else showToast(r.error, 'error');
  };

  const remove = async (doc: ChecklistDoc) => {
    if (!window.confirm(manage ? `Remove ${doc.documentType} from this employee's record?` : `Take back your ${doc.documentType}?`)) return;
    const r = await docApi<Checklist>('/remove', 'POST', { ...who, documentTypeId: doc.documentTypeId });
    if (r.ok) done(r.data, `${doc.documentType} removed.`);
    else showToast(r.error, 'error');
  };

  if (error) return <div className="frappe-empty">{error}</div>;
  if (!data) return <div className="frappe-empty">Loading documents…</div>;

  const s = data.summary;
  const missingTypes = data.types.filter((t) => !data.documents.some((d) => d.documentTypeId === t.id && d.status !== 'Missing'));

  return (
    <div className="doc-checklist">
      <div className="doc-checklist__head">
        <div className="doc-checklist__summary">
          {s.due > 0 && <Badge variant="warning">{s.due} due</Badge>}
          {s.inReview > 0 && <Badge variant="info">{s.inReview} in review</Badge>}
          {s.expired > 0 && <Badge variant="error">{s.expired} expired</Badge>}
          {s.expiring > 0 && <Badge variant="warning">{s.expiring} expiring soon</Badge>}
          {s.due === 0 && s.inReview === 0 && s.expired === 0 && <Badge variant="success">All documents on file</Badge>}
        </div>
        {manage && (
          <Button size="sm" variant="outline" icon={<Send size={14} />} onClick={() => open({ kind: 'request' })}>
            Ask for a document
          </Button>
        )}
      </div>
      {!compact && !manage && <p className="doc-checklist__hint">PDF or image, up to 5 MB. HR checks each upload before it counts as on file.</p>}

      <ul className="doc-checklist__list">
        {data.documents.map((d) => {
          const ui = STATUS_UI[d.status];
          const canView = d.hasFile && d.id;
          const canTakeBack = !manage && ['Submitted', 'Rejected'].includes(d.status) && !d.verifiedOn;
          return (
            <li key={d.documentTypeId} className={`doc-checklist__row is-${d.status.toLowerCase()}`}>
              <div className="doc-checklist__main">
                <div className="doc-checklist__title">
                  <span>{d.documentType}</span>
                  {d.isRequired && d.status !== 'Missing' && <span className="doc-checklist__req">Required</span>}
                </div>
                <div className="doc-checklist__meta">
                  {d.documentNumber && <span>No. {d.documentNumber}</span>}
                  {d.expiryDate && (
                    <span className={d.expiry === 'expired' ? 'is-bad' : d.expiry === 'expiring' ? 'is-warn' : ''}>
                      {d.expiry === 'expired' ? 'Expired' : 'Expires'} {fmtDate(d.expiryDate)}
                    </span>
                  )}
                  {d.dueDate && d.status === 'Pending' && <span className="is-warn">Due {fmtDate(d.dueDate)}</span>}
                  {d.verifiedOn && d.status === 'Verified' && <span>Verified {fmtDate(d.verifiedOn)}</span>}
                  {d.fileSize && <span>{d.fileSize}</span>}
                </div>
                {d.status === 'Rejected' && d.remarks && <div className="doc-checklist__remarks">HR: {d.remarks}</div>}
              </div>
              <Badge variant={ui.variant}>{ui.label}</Badge>
              <div className="doc-checklist__actions">
                {canView && (
                  <Button size="sm" variant="ghost" icon={<Eye size={14} />} onClick={() => viewDocumentFile(d.id!, (m) => showToast(m, 'error'))}>
                    View
                  </Button>
                )}
                {manage && d.status === 'Submitted' && (
                  <Button size="sm" variant="primary" onClick={() => open({ kind: 'review', doc: d })}>
                    Review
                  </Button>
                )}
                {(manage || d.status !== 'Verified' || d.expiry) && (
                  <Button size="sm" variant="outline" icon={<Upload size={14} />} onClick={() => open({ kind: 'upload', doc: d })}>
                    {manage ? (d.hasFile ? 'Replace for them' : 'Upload for them') : d.hasFile ? 'Replace' : 'Upload'}
                  </Button>
                )}
                {manage && ['Verified', 'Rejected'].includes(d.status) && (
                  <Button size="sm" variant="ghost" icon={<RotateCcw size={14} />} onClick={() => open({ kind: 'request', typeId: d.documentTypeId })}>
                    Ask for it again
                  </Button>
                )}
                {((manage && d.status !== 'Missing') || canTakeBack) && (
                  <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={() => remove(d)} aria-label={`Remove ${d.documentType}`}>
                    Remove
                  </Button>
                )}
              </div>
            </li>
          );
        })}
        {!manage &&
          missingTypes
            .filter((t) => !t.isRequired)
            .map((t) => (
              <li key={t.id} className="doc-checklist__row is-optional">
                <div className="doc-checklist__main">
                  <div className="doc-checklist__title">
                    <span>{t.name}</span>
                  </div>
                    <div className="doc-checklist__meta"><span>Optional</span></div>
                </div>
                <span className="dc-pill is-neutral">Not given</span>
                <div className="doc-checklist__actions">
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<FilePlus2 size={14} />}
                    onClick={() =>
                      open({
                        kind: 'upload',
                        doc: { documentTypeId: t.id, documentType: t.name, isRequired: false, hasNumber: t.hasNumber, hasExpiry: t.hasExpiry, status: 'Missing', documentNumber: null, expiryDate: null, dueDate: null, verifiedOn: null, hasFile: false, expiry: null },
                      })
                    }
                  >
                    Add
                  </Button>
                </div>
              </li>
            ))}
      </ul>

      {data.other.length > 0 && (
        <div className="doc-checklist__other">
          <h4>Other documents</h4>
          <ul className="doc-checklist__list">
            {data.other.map((o) => (
              <li key={o.id} className="doc-checklist__row">
                <div className="doc-checklist__main">
                  <div className="doc-checklist__title"><span>{o.title}</span></div>
                  <div className="doc-checklist__meta"><span>{o.category}</span><span>{o.fileSize}</span><span>{fmtDate(o.uploadedAt)}</span></div>
                </div>
                <span className="dc-pill is-success">On file</span>
                <div className="doc-checklist__actions">
                  {o.hasFile && <Button size="sm" variant="ghost" icon={<Eye size={14} />} onClick={() => viewDocumentFile(o.id, (m) => showToast(m, 'error'))}>View</Button>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Modal
        isOpen={dialog?.kind === 'upload'}
        onClose={() => setDialog(null)}
        title={dialog?.kind === 'upload' ? `${manage ? 'Upload for them' : 'Upload'}: ${dialog.doc.documentType}` : ''}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="primary" isLoading={busy} disabled={!file} onClick={submitUpload}>Upload</Button>
          </>
        }
      >
        {dialog?.kind === 'upload' && (
          <div className="frappe-form-grid">
            <label className="frappe-field">
              <span>File (PDF, PNG, JPG or WEBP, up to 5 MB)</span>
              <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            </label>
            {dialog.doc.hasNumber && <Input label="Document number" value={number} onChange={(e) => setNumber(e.target.value)} maxLength={100} />}
            {dialog.doc.hasExpiry && <Input label="Valid until" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />}
            <p className="doc-checklist__hint">
              {manage ? 'A document you upload for someone else is marked on file straight away.' : 'HR checks the upload before it counts as on file.'}
            </p>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={dialog?.kind === 'review'}
        onClose={() => setDialog(null)}
        title={dialog?.kind === 'review' ? `Review: ${dialog.doc.documentType}` : ''}
        footer={
          <>
            <Button variant="danger" icon={<XCircle size={14} />} isLoading={busy} disabled={!remarks.trim()} onClick={() => review('Rejected')}>Reject</Button>
            <Button variant="primary" icon={<CheckCircle2 size={14} />} isLoading={busy} onClick={() => review('Verified')}>Verify</Button>
          </>
        }
      >
        {dialog?.kind === 'review' && (
          <div className="frappe-form-grid">
            <div className="doc-checklist__meta">
              {dialog.doc.documentNumber && <span>No. {dialog.doc.documentNumber}</span>}
              {dialog.doc.expiryDate && <span>Valid until {fmtDate(dialog.doc.expiryDate)}</span>}
            </div>
            {dialog.doc.id && (
              <Button variant="outline" icon={<Eye size={14} />} onClick={() => viewDocumentFile(dialog.doc.id!, (m) => showToast(m, 'error'))}>Open the file</Button>
            )}
            <label className="frappe-field">
              <span>Remarks (needed to reject)</span>
              <textarea rows={3} value={remarks} maxLength={500} placeholder="Say what is wrong, so they can fix it" onChange={(e) => setRemarks(e.target.value)} />
            </label>
          </div>
        )}
      </Modal>

      <Modal
        isOpen={dialog?.kind === 'request'}
        onClose={() => setDialog(null)}
        title="Ask for a document"
        footer={
          <>
            <Button variant="ghost" onClick={() => setDialog(null)}>Cancel</Button>
            <Button variant="primary" icon={<Send size={14} />} isLoading={busy} disabled={!typeId} onClick={request}>Send request</Button>
          </>
        }
      >
        <div className="frappe-form-grid">
          <Select
            label="Document"
            value={typeId}
            onChange={(e) => setTypeId(e.target.value)}
            placeholder="Choose a document type"
            options={data.types.map((t) => ({ value: t.id, label: t.name }))}
          />
          <Input label="Due by (optional)" type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
          <p className="doc-checklist__hint">The employee gets a notification and sees it as Pending on their documents.</p>
        </div>
      </Modal>
    </div>
  );
};

export default DocumentsChecklist;
