import React, { useEffect, useMemo, useState } from 'react';
import { Mail, Printer, Send } from 'lucide-react';
import { Badge, Button, Card, CardBody, Input, Select, Table, TableContainer, Tbody, Td, Th, Thead, Tr, useToast } from '../../components/ui';
import { safeFetchJson } from '../../utils/safeFetch';
import { openPrintable } from '../../utils/print';
import { EmployeeDbRecord, fetchEmployeesFromDb } from '../../services/employeeApi';

interface DocType { id: string; name: string; requires_approval?: number | boolean }
interface ResultRow { employeeId: string; employeeName?: string; employeeCode?: string; referenceNumber?: string; status?: string; emailed?: boolean; emailNote?: string; error?: string }
interface BatchResult { batchId: string; total: number; generated: number; emailed: number; emailConfigured: boolean; results: ResultRow[] }
interface Batch { id: string; documentType: string; total: number; generated: number; emailed: number; createdAt: string; createdBy: string | null }

const API = '/api/v1/document-management';

/** Generate the same document for many employees, print them together and e-mail each person their copy. */
export const BulkDocumentsPage: React.FC = () => {
  const { showToast } = useToast();
  const [types, setTypes] = useState<DocType[]>([]);
  const [employees, setEmployees] = useState<EmployeeDbRecord[]>([]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [typeId, setTypeId] = useState('');
  const [dept, setDept] = useState('');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [sendEmail, setSendEmail] = useState(false);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<BatchResult | null>(null);

  const loadBatches = async () => {
    const r = await safeFetchJson<{ success: boolean; data: Batch[] }>(`${API}/bulk`);
    if (r.ok && r.data?.success) setBatches(r.data.data);
  };
  useEffect(() => {
    safeFetchJson<{ success: boolean; data: DocType[] }>(`${API}/types`).then((r) => r.ok && r.data?.success && setTypes(r.data.data));
    fetchEmployeesFromDb({ status: 'active' }).then(setEmployees);
    loadBatches();
  }, []);

  const departments = useMemo(() => Array.from(new Set(employees.map((e) => e.departmentName).filter(Boolean))) as string[], [employees]);
  const visible = employees.filter(
    (e) => (!dept || e.departmentName === dept) && (!search || `${e.fullName} ${e.employeeId}`.toLowerCase().includes(search.toLowerCase()))
  );
  const allVisibleSelected = visible.length > 0 && visible.every((e) => selected.includes(e.id));
  const type = types.find((t) => t.id === typeId);

  const run = async () => {
    setRunning(true);
    setResult(null);
    const r = await safeFetchJson<{ success: boolean; data: BatchResult; error?: { message?: string } }>(`${API}/bulk-generate`, {
      method: 'POST',
      body: JSON.stringify({ documentTypeId: typeId, employeeIds: selected, sendEmail, emailSubject: subject, emailMessage: message }),
    });
    setRunning(false);
    if (!(r.ok && r.data?.success)) return showToast(r.data?.error?.message || r.error || 'Generation failed.', 'error');
    setResult(r.data.data);
    showToast(`${r.data.data.generated} of ${r.data.data.total} documents generated${sendEmail ? `, ${r.data.data.emailed} e-mailed` : ''}.`, 'success');
    loadBatches();
  };

  const print = async (batchId: string) => {
    const err = await openPrintable(`${API}/bulk/${batchId}/print?print=1`);
    if (err) showToast(err, 'error');
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Bulk Documents</h1>
          <p className="page-subtitle">Generate one letter for many employees, print them together, and e-mail each person their copy.</p>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1.2fr) minmax(0, 1fr)', gap: '1rem', alignItems: 'start' }}>
        <Card>
          <CardBody>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '0.75rem' }}>
              <Select label="Document" required placeholder="Choose document" options={types.map((t) => ({ value: t.id, label: t.name }))} value={typeId} onChange={(e) => setTypeId(e.target.value)} />
              <Select label="Department" options={[{ value: '', label: 'All departments' }, ...departments.map((d) => ({ value: d, label: d }))]} value={dept} onChange={(e) => setDept(e.target.value)} />
              <Input label="Search" placeholder="Name or ID" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', margin: '0.25rem 0 0.5rem', fontSize: '0.875rem' }}>
              <label style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  type="checkbox"
                  checked={allVisibleSelected}
                  onChange={(e) => setSelected(e.target.checked ? Array.from(new Set([...selected, ...visible.map((v) => v.id)])) : selected.filter((id) => !visible.some((v) => v.id === id)))}
                />
                Select all shown ({visible.length})
              </label>
              <span style={{ color: 'var(--text-muted)' }}>{selected.length} selected</span>
            </div>
            <div style={{ maxHeight: 340, overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: 8 }}>
              {visible.map((e) => (
                <label key={e.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '0.45rem 0.75rem', borderBottom: '1px solid var(--border-color)', fontSize: '0.875rem' }}>
                  <input type="checkbox" checked={selected.includes(e.id)} onChange={(ev) => setSelected(ev.target.checked ? [...selected, e.id] : selected.filter((x) => x !== e.id))} />
                  <span style={{ flex: 1 }}>{e.fullName} <span style={{ color: 'var(--text-muted)' }}>{e.employeeId}</span></span>
                  <span style={{ color: 'var(--text-muted)', fontSize: '0.8125rem' }}>{e.departmentName || '—'}</span>
                  {!e.email && <Badge variant="warning">No e-mail</Badge>}
                </label>
              ))}
              {visible.length === 0 && <p style={{ padding: '1rem', color: 'var(--text-muted)', margin: 0 }}>No employees match.</p>}
            </div>
          </CardBody>
        </Card>

        <Card>
          <CardBody>
            <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: '0.875rem', marginBottom: '0.75rem' }}>
              <input type="checkbox" checked={sendEmail} onChange={(e) => setSendEmail(e.target.checked)} />
              <Mail size={15} /> E-mail each employee their copy
            </label>
            {sendEmail && (
              <>
                <Input label="Subject" placeholder={`Your ${type?.name || 'document'}, {{employee_name}}`} value={subject} onChange={(e) => setSubject(e.target.value)} helperText="{{employee_name}} is replaced with each person's name." />
                <div className="form-group">
                  <label className="form-label">Message</label>
                  <textarea className="textarea" rows={4} value={message} onChange={(e) => setMessage(e.target.value)} placeholder="Optional note shown above the attachment" />
                </div>
              </>
            )}
            {type?.requires_approval ? (
              <p style={{ fontSize: '0.8125rem', color: 'var(--warning-text)', margin: '0 0 0.75rem' }}>
                {type.name} needs approval: documents are created as submitted and are e-mailed only after they are final.
              </p>
            ) : null}
            <Button icon={<Send size={15} />} isLoading={running} disabled={!typeId || selected.length === 0} onClick={run} style={{ width: '100%' }}>
              Generate {selected.length || ''} document{selected.length === 1 ? '' : 's'}
            </Button>
          </CardBody>
        </Card>
      </div>

      {result && (
        <div style={{ marginTop: '1.25rem' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.5rem' }}>
            <h2 style={{ fontSize: '1rem', margin: 0 }}>
              {result.generated} of {result.total} generated{sendEmail ? ` · ${result.emailed} e-mailed` : ''}
              {sendEmail && !result.emailConfigured && <Badge variant="warning" style={{ marginLeft: 8 }}>E-mail not set up on server</Badge>}
            </h2>
            {result.generated > 0 && <Button variant="secondary" icon={<Printer size={15} />} onClick={() => print(result.batchId)}>Print all / PDF</Button>}
          </div>
          <TableContainer>
            <Table>
              <Thead><Tr><Th>Employee</Th><Th>Reference</Th><Th>Status</Th><Th>E-mail</Th></Tr></Thead>
              <Tbody>
                {result.results.map((r) => (
                  <Tr key={r.employeeId}>
                    <Td>{r.employeeName || r.employeeId} <span style={{ color: 'var(--text-muted)' }}>{r.employeeCode}</span></Td>
                    <Td>{r.referenceNumber || '—'}</Td>
                    <Td>{r.error ? <Badge variant="error">{r.error}</Badge> : <Badge variant={r.status === 'FINAL' ? 'success' : 'warning'}>{r.status === 'FINAL' ? 'Final' : 'Waiting for approval'}</Badge>}</Td>
                    <Td style={{ color: 'var(--text-secondary)' }}>{r.emailed ? 'Sent' : r.emailNote || '—'}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        </div>
      )}

      <h2 style={{ fontSize: '1rem', margin: '1.5rem 0 0.5rem' }}>Recent batches</h2>
      <TableContainer>
        <Table>
          <Thead><Tr><Th>Document</Th><Th>Generated</Th><Th>E-mailed</Th><Th>By</Th><Th>When</Th><Th style={{ textAlign: 'right' }}> </Th></Tr></Thead>
          <Tbody>
            {batches.length === 0 && <Tr><Td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No batches yet.</Td></Tr>}
            {batches.map((b) => (
              <Tr key={b.id}>
                <Td>{b.documentType}</Td>
                <Td>{b.generated} / {b.total}</Td>
                <Td>{b.emailed}</Td>
                <Td style={{ color: 'var(--text-secondary)' }}>{b.createdBy || '—'}</Td>
                <Td style={{ color: 'var(--text-secondary)' }}>{String(b.createdAt).slice(0, 16).replace('T', ' ')}</Td>
                <Td style={{ textAlign: 'right' }}>{b.generated > 0 && <Button size="sm" variant="ghost" icon={<Printer size={14} />} onClick={() => print(b.id)}>Print</Button>}</Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </TableContainer>
    </div>
  );
};

export default BulkDocumentsPage;
