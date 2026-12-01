import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Eye, Pencil, Plus, Trash2 } from 'lucide-react';
import { Button, Drawer, Input, Modal, Tabs, useToast } from '../../components/ui';
import { DocumentsChecklist, DocTypeInfo, docApi, fmtDate, viewDocumentFile } from '../../components/documents/DocumentsChecklist';

interface RegisterRow {
  userId: string; name: string; code: string; department: string | null; designation: string | null;
  counts: Record<string, number>; due: number; inReview: number; expired: number; expiring: number; total: number;
}
interface Register { rows: RegisterRow[]; totals: { employees: number; complete: number; due: number; inReview: number; expiring: number; expired: number }; requiredTypes: number }
interface QueueRow { id: string; userId: string; name: string; code: string; documentType: string; documentNumber: string | null; expiryDate: string | null; fileSize: string; uploadedAt: string }
interface ExpiringRow { id: string; userId: string; name: string; code: string; documentType: string; documentNumber: string | null; expiryDate: string; state: 'expired' | 'expiring' }
type TypeRow = DocTypeInfo & { description: string | null; inUse: number };

const EMPTY_TYPE = { name: '', description: '', isRequired: false, hasNumber: false, hasExpiry: false };

/**
 * Employee documents for HR (Frappe-style Employee Document): who has given what, uploads waiting
 * for review, documents running out, and the document types every employee is asked for.
 */
export const EmployeeDocumentsPage: React.FC = () => {
  const { showToast } = useToast();
  const [tab, setTab] = useState('compliance');
  const [register, setRegister] = useState<Register | null>(null);
  const [queue, setQueue] = useState<QueueRow[]>([]);
  const [expiring, setExpiring] = useState<ExpiringRow[]>([]);
  const [types, setTypes] = useState<TypeRow[]>([]);
  const [q, setQ] = useState('');
  const [dept, setDept] = useState('');
  const [only, setOnly] = useState<'' | 'due' | 'review' | 'complete'>('');
  const [days, setDays] = useState(30);
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const [typeForm, setTypeForm] = useState<(typeof EMPTY_TYPE & { id?: string }) | null>(null);

  const load = useCallback(async () => {
    const [r, qu, ex, ty] = await Promise.all([
      docApi<Register>('/register'),
      docApi<QueueRow[]>('/review-queue'),
      docApi<ExpiringRow[]>(`/expiring?days=${days}`),
      docApi<TypeRow[]>('/types'),
    ]);
    if (r.ok) setRegister(r.data);
    else showToast(r.error, 'error');
    if (qu.ok) setQueue(qu.data);
    if (ex.ok) setExpiring(ex.data);
    if (ty.ok) setTypes(ty.data);
  }, [days, showToast]);
  useEffect(() => {
    load();
  }, [load]);

  const departments = useMemo(() => Array.from(new Set((register?.rows || []).map((r) => r.department).filter(Boolean))) as string[], [register]);
  const rows = useMemo(
    () =>
      (register?.rows || []).filter((r) => {
        if (q && !`${r.name} ${r.code}`.toLowerCase().includes(q.toLowerCase())) return false;
        if (dept && r.department !== dept) return false;
        if (only === 'due' && r.due === 0) return false;
        if (only === 'review' && r.inReview === 0) return false;
        if (only === 'complete' && (r.due > 0 || r.inReview > 0)) return false;
        return true;
      }),
    [register, q, dept, only]
  );

  const saveType = async () => {
    if (!typeForm) return;
    const r = await docApi<TypeRow[]>(typeForm.id ? `/types/${typeForm.id}` : '/types', typeForm.id ? 'PUT' : 'POST', typeForm);
    if (!r.ok) return showToast(r.error, 'error');
    setTypes(r.data);
    setTypeForm(null);
    showToast('Document type saved.', 'success');
    load();
  };
  const deleteType = async (t: TypeRow) => {
    if (!window.confirm(`Delete the document type "${t.name}"?`)) return;
    const r = await docApi<TypeRow[]>(`/types/${t.id}`, 'DELETE');
    if (!r.ok) return showToast(r.error, 'error');
    setTypes(r.data);
    load();
  };

  const t = register?.totals;
  const pct = (r: RegisterRow) => (r.total ? Math.round(((r.counts.Verified || 0) / r.total) * 100) : 100);

  return (
    <div className="dc-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Employee Documents</h1>
          <p className="page-subtitle">Collect, verify and track the documents every employee must give.</p>
        </div>
      </div>

      <div className="dc-stats">
        <button className="dc-stat" onClick={() => { setTab('compliance'); setOnly(''); }}>
          <div className="dc-stat__label">Employees</div>
          <div className="dc-stat__value">{t?.employees ?? '–'}</div>
        </button>
        <button className="dc-stat is-good" onClick={() => { setTab('compliance'); setOnly('complete'); }}>
          <div className="dc-stat__label">All documents on file</div>
          <div className="dc-stat__value">{t?.complete ?? '–'}</div>
        </button>
        <button className="dc-stat is-warn" onClick={() => { setTab('compliance'); setOnly('due'); }}>
          <div className="dc-stat__label">Documents due</div>
          <div className="dc-stat__value">{t?.due ?? '–'}</div>
        </button>
        <button className="dc-stat" onClick={() => setTab('review')}>
          <div className="dc-stat__label">Waiting for review</div>
          <div className="dc-stat__value">{queue.length}</div>
        </button>
        <button className="dc-stat is-bad" onClick={() => setTab('expiring')}>
          <div className="dc-stat__label">Expired or expiring</div>
          <div className="dc-stat__value">{expiring.length}</div>
        </button>
      </div>

      <Tabs
        activeTab={tab}
        onChange={setTab}
        tabs={[
          { id: 'compliance', label: 'Compliance' },
          { id: 'review', label: 'Review queue', count: queue.length },
          { id: 'expiring', label: 'Expiring', count: expiring.length },
          { id: 'types', label: 'Document types', count: types.length },
        ]}
      />

      {tab === 'compliance' && (
        <div className="dc-card">
          <div className="dc-card__head">
            <div className="dc-toolbar" style={{ width: '100%' }}>
              <div className="dc-grow"><input className="dc-input" placeholder="Search employee or ID" value={q} onChange={(e) => setQ(e.target.value)} /></div>
              <select className="dc-input" value={dept} onChange={(e) => setDept(e.target.value)} aria-label="Department">
                <option value="">All departments</option>
                {departments.map((d) => <option key={d} value={d}>{d}</option>)}
              </select>
              <select className="dc-input" value={only} onChange={(e) => setOnly(e.target.value as any)} aria-label="Status">
                <option value="">Everyone</option>
                <option value="due">Documents due</option>
                <option value="review">Waiting for review</option>
                <option value="complete">All on file</option>
              </select>
            </div>
          </div>
          <div className="dc-scroll">
            <table className="dc-list">
              <thead>
                <tr><th>Employee</th><th>Department</th><th>On file</th><th className="dc-num">Due</th><th className="dc-num">In review</th><th className="dc-num">Expiring</th><th /></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.userId} className="is-clickable" onClick={() => setPerson({ id: r.userId, name: r.name })}>
                    <td><div>{r.name}</div><div className="dc-sub">{r.code}{r.designation ? ` · ${r.designation}` : ''}</div></td>
                    <td>{r.department || '–'}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                        <div className="dc-progress"><span style={{ width: `${pct(r)}%` }} /></div>
                        <span className="dc-sub">{r.counts.Verified || 0}/{r.total}</span>
                      </div>
                    </td>
                    <td className="dc-num">{r.due ? <span className="dc-pill is-warning">{r.due}</span> : '0'}</td>
                    <td className="dc-num">{r.inReview ? <span className="dc-pill is-info">{r.inReview}</span> : '0'}</td>
                    <td className="dc-num">{r.expired + r.expiring ? <span className={`dc-pill ${r.expired ? 'is-error' : 'is-warning'}`}>{r.expired + r.expiring}</span> : '0'}</td>
                    <td className="dc-num"><Button size="sm" variant="ghost">Open</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!rows.length && <div className="dc-empty">{register ? 'No employees match these filters.' : 'Loading…'}</div>}
          </div>
        </div>
      )}

      {tab === 'review' && (
        <div className="dc-card">
          <div className="dc-scroll">
            <table className="dc-list">
              <thead><tr><th>Employee</th><th>Document</th><th>Number</th><th>Valid until</th><th>Uploaded</th><th /></tr></thead>
              <tbody>
                {queue.map((r) => (
                  <tr key={r.id}>
                    <td><div>{r.name}</div><div className="dc-sub">{r.code}</div></td>
                    <td>{r.documentType}<div className="dc-sub">{r.fileSize}</div></td>
                    <td>{r.documentNumber || '–'}</td>
                    <td>{fmtDate(r.expiryDate) || '–'}</td>
                    <td>{fmtDate(r.uploadedAt)}</td>
                    <td className="dc-num" style={{ whiteSpace: 'nowrap' }}>
                      <Button size="sm" variant="ghost" icon={<Eye size={14} />} onClick={() => viewDocumentFile(r.id, (m) => showToast(m, 'error'))}>View</Button>
                      <Button size="sm" variant="primary" onClick={() => setPerson({ id: r.userId, name: r.name })}>Review</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!queue.length && <div className="dc-empty">Nothing is waiting for review.</div>}
          </div>
        </div>
      )}

      {tab === 'expiring' && (
        <div className="dc-card">
          <div className="dc-card__head">
            <h3>Verified documents that have expired or expire soon</h3>
            <select className="dc-input" value={days} onChange={(e) => setDays(Number(e.target.value))} aria-label="Window">
              {[30, 60, 90, 180].map((d) => <option key={d} value={d}>Next {d} days</option>)}
            </select>
          </div>
          <div className="dc-scroll">
            <table className="dc-list">
              <thead><tr><th>Employee</th><th>Document</th><th>Number</th><th>Valid until</th><th>State</th><th /></tr></thead>
              <tbody>
                {expiring.map((r) => (
                  <tr key={r.id}>
                    <td><div>{r.name}</div><div className="dc-sub">{r.code}</div></td>
                    <td>{r.documentType}</td>
                    <td>{r.documentNumber || '–'}</td>
                    <td>{fmtDate(r.expiryDate)}</td>
                    <td><span className={`dc-pill ${r.state === 'expired' ? 'is-error' : 'is-warning'}`}>{r.state === 'expired' ? 'Expired' : 'Expiring'}</span></td>
                    <td className="dc-num"><Button size="sm" variant="outline" onClick={() => setPerson({ id: r.userId, name: r.name })}>Ask for renewal</Button></td>
                  </tr>
                ))}
              </tbody>
            </table>
            {!expiring.length && <div className="dc-empty">No document expires in this window.</div>}
          </div>
        </div>
      )}

      {tab === 'types' && (
        <div className="dc-card">
          <div className="dc-card__head">
            <h3>Document types</h3>
            <Button size="sm" variant="primary" icon={<Plus size={14} />} onClick={() => setTypeForm({ ...EMPTY_TYPE })}>New type</Button>
          </div>
          <div className="dc-scroll">
            <table className="dc-list">
              <thead><tr><th>Name</th><th>Required</th><th>Has number</th><th>Has expiry</th><th className="dc-num">On record</th><th /></tr></thead>
              <tbody>
                {types.map((ty) => (
                  <tr key={ty.id}>
                    <td><div>{ty.name}</div>{ty.description && <div className="dc-sub">{ty.description}</div>}</td>
                    <td>{ty.isRequired ? <span className="dc-pill is-info">Required</span> : <span className="dc-sub">Optional</span>}</td>
                    <td>{ty.hasNumber ? 'Yes' : '–'}</td>
                    <td>{ty.hasExpiry ? 'Yes' : '–'}</td>
                    <td className="dc-num">{ty.inUse}</td>
                    <td className="dc-num" style={{ whiteSpace: 'nowrap' }}>
                      <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={() => setTypeForm({ id: ty.id, name: ty.name, description: ty.description || '', isRequired: ty.isRequired, hasNumber: ty.hasNumber, hasExpiry: ty.hasExpiry })}>Edit</Button>
                      <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} disabled={ty.inUse > 0} title={ty.inUse > 0 ? 'In use: make it optional instead' : undefined} onClick={() => deleteType(ty)}>Delete</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <Drawer isOpen={!!person} onClose={() => { setPerson(null); }} title={person ? `${person.name}: documents` : ''} width="640px">
        {person && <DocumentsChecklist employeeId={person.id} onChanged={load} />}
      </Drawer>

      <Modal
        isOpen={!!typeForm}
        onClose={() => setTypeForm(null)}
        title={typeForm?.id ? 'Edit document type' : 'New document type'}
        footer={<><Button variant="ghost" onClick={() => setTypeForm(null)}>Cancel</Button><Button variant="primary" onClick={saveType} disabled={!typeForm?.name.trim()}>Save</Button></>}
      >
        {typeForm && (
          <div className="frappe-form-grid">
            <Input label="Name" value={typeForm.name} maxLength={100} onChange={(e) => setTypeForm({ ...typeForm, name: e.target.value })} />
            <Input label="Description" value={typeForm.description} maxLength={500} onChange={(e) => setTypeForm({ ...typeForm, description: e.target.value })} />
            <label className="dc-check"><input type="checkbox" checked={typeForm.isRequired} onChange={(e) => setTypeForm({ ...typeForm, isRequired: e.target.checked })} /> Every employee must give this</label>
            <label className="dc-check"><input type="checkbox" checked={typeForm.hasNumber} onChange={(e) => setTypeForm({ ...typeForm, hasNumber: e.target.checked })} /> Has a document number</label>
            <label className="dc-check"><input type="checkbox" checked={typeForm.hasExpiry} onChange={(e) => setTypeForm({ ...typeForm, hasExpiry: e.target.checked })} /> Has an expiry date</label>
          </div>
        )}
      </Modal>
    </div>
  );
};

export default EmployeeDocumentsPage;
