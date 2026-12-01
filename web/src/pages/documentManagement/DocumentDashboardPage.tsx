import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CheckCircle2, ClipboardCheck, Eye, FilePlus2, FileStack, Files, LayoutTemplate, Printer, Settings2, XCircle } from 'lucide-react';
import { Button, Drawer, useToast } from '../../components/ui';
import { safeFetchJson } from '../../utils/safeFetch';
import { fmtDate } from '../../components/documents/DocumentsChecklist';

type Status = 'Draft' | 'Pending approval' | 'Issued' | 'Rejected' | 'Cancelled';
interface Row {
  id: string; source: 'template' | 'generator'; title: string; typeName: string; status: Status; reference: string | null;
  employeeName: string | null; employeeCode: string | null; createdAt: string; createdBy: string | null; hasFile: boolean;
}
interface Register { rows: Row[]; matched: number; summary: { total: number; thisMonth: number; pending: number; employees: number }; types: string[] }
interface Entry extends Row { fields: [string, string][]; timeline: { at: string; label: string; by?: string | null; note?: string | null }[]; canApprove: boolean }

const PILL: Record<Status, string> = { Draft: 'is-neutral', 'Pending approval': 'is-warning', Issued: 'is-success', Rejected: 'is-error', Cancelled: 'is-neutral' };

function authHeaders(): Record<string, string> {
  const token = localStorage.getItem('hrms_token') || localStorage.getItem('token');
  const tenant = localStorage.getItem('hrms_active_tenant_id');
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(tenant ? { 'x-tenant-id': tenant } : {}) };
}

/** Opens the issued document (PDF or printable page) in a new tab, with the login token. */
async function openIssued(row: { id: string; source: Row['source'] }, onError: (m: string) => void) {
  const tab = window.open('', '_blank');
  try {
    const url = row.source === 'generator' ? `/api/v1/document-management/generator/${row.id}/pdf?inline=1` : `/api/v1/document-management/${row.id}/download`;
    const res = await fetch(url, { headers: authHeaders() });
    if (!res.ok) {
      const j = await res.json().catch(() => null);
      throw new Error(j?.error?.message || 'The document could not be opened.');
    }
    const blobUrl = URL.createObjectURL(await res.blob());
    if (tab) tab.location.href = blobUrl;
    setTimeout(() => URL.revokeObjectURL(blobUrl), 120_000);
  } catch (err: any) {
    tab?.close();
    onError(err.message);
  }
}

/**
 * Document Center (Frappe-style list view): every letter and certificate the company has issued,
 * from the generator, smart templates and bulk runs, with filters and a detail panel.
 */
export const DocumentDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const [data, setData] = useState<Register | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [q, setQ] = useState('');
  const [type, setType] = useState('');
  const [status, setStatus] = useState('');
  const [source, setSource] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [entry, setEntry] = useState<Entry | null>(null);
  const [remarks, setRemarks] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const params = new URLSearchParams(Object.entries({ q, type, status, source, from, to }).filter(([, v]) => v) as [string, string][]);
    const r = await safeFetchJson<{ success: boolean; data: Register }>(`/api/v1/document-management/register?${params}`);
    if (r.ok && r.data?.success) {
      setData(r.data.data);
      setError(null);
    } else setError(r.error || 'Could not load documents.');
  }, [q, type, status, source, from, to]);
  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);

  const openEntry = async (row: Row) => {
    setRemarks('');
    const r = await safeFetchJson<{ success: boolean; data: Entry }>(`/api/v1/document-management/register/${row.source}/${row.id}`);
    if (r.ok && r.data?.success) setEntry(r.data.data);
    else showToast(r.error || 'Could not open the document.', 'error');
  };

  const decide = async (action: 'APPROVE' | 'REJECT') => {
    if (!entry) return;
    if (action === 'REJECT' && !remarks.trim()) return showToast('Say why it is rejected.', 'error');
    setBusy(true);
    const r = await safeFetchJson<any>(`/api/v1/document-management/${entry.id}/approve`, { method: 'POST', body: JSON.stringify({ action, comments: remarks }) });
    setBusy(false);
    if (!(r.ok && r.data?.success)) return showToast(r.error || 'Could not save the decision.', 'error');
    showToast(action === 'APPROVE' ? 'Approved and issued.' : 'Rejected.', 'success');
    await load();
    openEntry(entry);
  };

  const s = data?.summary;
  const filtered = !!(q || type || status || source || from || to);

  return (
    <div className="dc-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Document Center</h1>
          <p className="page-subtitle">Letters and certificates issued to employees, and the documents employees give HR.</p>
        </div>
        <div className="page-actions">
          <Button variant="primary" icon={<FilePlus2 size={15} />} onClick={() => navigate('/document-management/generate')}>New document</Button>
        </div>
      </div>

      <div className="dc-stats">
        <button className="dc-stat" onClick={() => { setStatus(''); setFrom(''); }}>
          <div className="dc-stat__label">Documents issued</div>
          <div className="dc-stat__value">{s?.total ?? '–'}</div>
        </button>
        <button
          className="dc-stat"
          onClick={() => {
            const d = new Date();
            setFrom(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`);
          }}
        >
          <div className="dc-stat__label">This month</div>
          <div className="dc-stat__value">{s?.thisMonth ?? '–'}</div>
        </button>
        <button className="dc-stat is-warn" onClick={() => setStatus('Pending approval')}>
          <div className="dc-stat__label">Waiting for approval</div>
          <div className="dc-stat__value">{s?.pending ?? '–'}</div>
        </button>
        <div className="dc-stat">
          <div className="dc-stat__label">Employees with documents</div>
          <div className="dc-stat__value">{s?.employees ?? '–'}</div>
        </div>
      </div>

      <div className="dc-shortcuts">
        {[
          { icon: <FilePlus2 size={16} />, label: 'Document Generator', hint: 'Letters filled from records', to: '/document-management/generate' },
          { icon: <ClipboardCheck size={16} />, label: 'Employee Documents', hint: 'Collect and verify', to: '/document-management/employee-documents' },
          { icon: <FileStack size={16} />, label: 'Bulk Documents', hint: 'Many employees at once', to: '/document-management/bulk' },
          { icon: <LayoutTemplate size={16} />, label: 'Smart Templates', hint: 'Your own wording', to: '/document-management/templates' },
          { icon: <Settings2 size={16} />, label: 'Document Types', hint: 'Categories and approvals', to: '/document-management/types' },
          { icon: <Files size={16} />, label: 'Document Uploads', hint: 'Other files on record', to: '/documents' },
        ].map((x) => (
          <button key={x.to} className="dc-shortcut" onClick={() => navigate(x.to)}>
            <span className="dc-shortcut__icon">{x.icon}</span>
            <span><span className="dc-shortcut__label">{x.label}</span><span className="dc-shortcut__hint">{x.hint}</span></span>
          </button>
        ))}
      </div>

      <div className="dc-card">
        <div className="dc-card__head">
          <div className="dc-toolbar" style={{ width: '100%' }}>
            <div className="dc-grow"><input className="dc-input" placeholder="Search title, employee or reference" value={q} onChange={(e) => setQ(e.target.value)} /></div>
            <select className="dc-input" value={type} onChange={(e) => setType(e.target.value)} aria-label="Document type">
              <option value="">All types</option>
              {(data?.types || []).map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
            <select className="dc-input" value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Status">
              <option value="">Any status</option>
              {(['Issued', 'Pending approval', 'Rejected', 'Draft', 'Cancelled'] as Status[]).map((x) => <option key={x} value={x}>{x}</option>)}
            </select>
            <select className="dc-input" value={source} onChange={(e) => setSource(e.target.value)} aria-label="Made with">
              <option value="">Made with anything</option>
              <option value="generator">Document Generator</option>
              <option value="template">Smart templates / bulk</option>
            </select>
            <input className="dc-input" type="date" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" style={{ width: 'auto' }} />
            <input className="dc-input" type="date" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" style={{ width: 'auto' }} />
            {filtered && <Button size="sm" variant="ghost" onClick={() => { setQ(''); setType(''); setStatus(''); setSource(''); setFrom(''); setTo(''); }}>Clear</Button>}
          </div>
        </div>
        <div className="dc-scroll">
          <table className="dc-list">
            <thead>
              <tr><th>Document</th><th>Employee</th><th>Status</th><th>Reference</th><th>Issued</th><th>By</th><th /></tr>
            </thead>
            <tbody>
              {(data?.rows || []).map((r) => (
                <tr key={`${r.source}-${r.id}`} className="is-clickable" onClick={() => openEntry(r)}>
                  <td><div>{r.title}</div><div className="dc-sub">{r.typeName}</div></td>
                  <td>{r.employeeName ? <><div>{r.employeeName}</div><div className="dc-sub">{r.employeeCode}</div></> : '–'}</td>
                  <td><span className={`dc-pill ${PILL[r.status]}`}>{r.status}</span></td>
                  <td className="dc-sub">{r.reference || '–'}</td>
                  <td>{fmtDate(r.createdAt)}</td>
                  <td className="dc-sub">{r.createdBy || '–'}</td>
                  <td className="dc-num" onClick={(e) => e.stopPropagation()}>
                    <Button size="sm" variant="ghost" icon={<Eye size={14} />} disabled={!r.hasFile} title={r.hasFile ? 'Open' : 'No file stored for this record'} onClick={() => openIssued(r, (m) => showToast(m, 'error'))}>
                      Open
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {error && <div className="dc-empty">{error}</div>}
          {!error && data && !data.rows.length && (
            <div className="dc-empty">
              {filtered ? 'No document matches these filters.' : 'No documents issued yet. Use New document to make the first one.'}
            </div>
          )}
          {!data && !error && <div className="dc-empty">Loading…</div>}
          {data && data.matched > data.rows.length && <div className="dc-empty">Showing the latest {data.rows.length} of {data.matched}. Narrow the filters to see others.</div>}
        </div>
      </div>

      <Drawer isOpen={!!entry} onClose={() => setEntry(null)} title={entry?.title || ''} width="520px">
        {entry && (
          <div className="dc-detail">
            <div className="dc-detail__head">
              <span className={`dc-pill ${PILL[entry.status]}`}>{entry.status}</span>
              <span className="dc-sub">{entry.typeName}</span>
            </div>
            <dl className="dc-fields">
              <dt>Employee</dt><dd>{entry.employeeName ? `${entry.employeeName} (${entry.employeeCode || '–'})` : '–'}</dd>
              <dt>Issued</dt><dd>{fmtDate(entry.createdAt)}{entry.createdBy ? ` by ${entry.createdBy}` : ''}</dd>
              {entry.fields.map(([k, v]) => (
                <React.Fragment key={k}><dt>{k}</dt><dd>{v}</dd></React.Fragment>
              ))}
            </dl>
            <div className="dc-detail__actions">
              <Button variant="outline" icon={<Eye size={14} />} disabled={!entry.hasFile} onClick={() => openIssued(entry, (m) => showToast(m, 'error'))}>Open</Button>
              <Button variant="outline" icon={<Printer size={14} />} disabled={!entry.hasFile} onClick={() => openIssued(entry, (m) => showToast(m, 'error'))}>Print</Button>
            </div>

            {entry.canApprove && (
              <div className="dc-approve">
                <h4>Approval</h4>
                <textarea rows={3} className="dc-input" style={{ height: 'auto', padding: '8px 10px' }} placeholder="Comments (needed to reject)" value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                <div className="dc-detail__actions">
                  <Button variant="danger" icon={<XCircle size={14} />} isLoading={busy} onClick={() => decide('REJECT')}>Reject</Button>
                  <Button variant="primary" icon={<CheckCircle2 size={14} />} isLoading={busy} onClick={() => decide('APPROVE')}>Approve</Button>
                </div>
              </div>
            )}

            <h4 className="dc-timeline__title">Timeline</h4>
            <ol className="dc-timeline">
              {entry.timeline.map((t, i) => (
                <li key={i}>
                  <div className="dc-timeline__label">{t.label}{t.by ? <span className="dc-sub"> · {t.by}</span> : null}</div>
                  <div className="dc-sub">{new Date(t.at).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })}</div>
                  {t.note && <div className="dc-timeline__note">{t.note}</div>}
                </li>
              ))}
            </ol>
          </div>
        )}
      </Drawer>
    </div>
  );
};

export default DocumentDashboardPage;
