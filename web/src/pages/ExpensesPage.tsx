import React, { useEffect, useState } from 'react';
import { Check, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Badge, Button, Input, Modal, Select, Table, TableContainer, Tabs, Tbody, Td, Th, Thead, Tr, useToast } from '../components/ui';
import { safeFetchJson } from '../utils/safeFetch';
import { openPrint } from '../utils/print';

interface ExpenseType { id: string; name: string; maxPerClaim: number; requiresReceipt: boolean; isActive: boolean }
interface ClaimLine { expenseType: string; expenseDate: string; description?: string; amount: number; sanctionedAmount?: number | null; receiptUrl?: string | null }
interface Claim {
  id: string; userId: string; employeeName: string; employeeCode: string; title: string; totalClaimed: number; totalSanctioned: number | null;
  advanceAdjusted: number; payable: number | null; status: string; reviewNote: string | null; createdAt: string; lines: ClaimLine[];
}
interface Advance {
  id: string; userId: string; employeeName: string; employeeCode: string; purpose: string; amount: number; paidAmount: number;
  settledAmount: number; recoveredAmount: number; outstanding: number; status: string; createdAt: string;
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const r = await safeFetchJson<{ success: boolean; data: T; error?: { message?: string } }>(`/api/v1/lifecycle${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (r.ok && r.data?.success) return { ok: true, data: r.data.data };
  return { ok: false, error: r.data?.error?.message || r.error || 'Request failed.' };
}

const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
const today = () => new Date().toISOString().slice(0, 10);
const variant = (s: string) => (['APPROVED', 'PAID', 'SETTLED'].includes(s) ? 'success' : s === 'REJECTED' ? 'error' : 'warning');
const cap = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();
const emptyLine = (): ClaimLine => ({ expenseType: '', expenseDate: today(), description: '', amount: 0, receiptUrl: '' });

export const ExpensesPage: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const role = String(user?.role || '').toLowerCase();
  const isHr = ['admin', 'employer', 'hr', 'super_admin'].includes(role);

  const [tab, setTab] = useState('claims');
  const [types, setTypes] = useState<ExpenseType[]>([]);
  const [claims, setClaims] = useState<Claim[]>([]);
  const [advances, setAdvances] = useState<Advance[]>([]);
  const [myAdvances, setMyAdvances] = useState<Advance[]>([]);
  const [claimOpen, setClaimOpen] = useState(false);
  const [claimForm, setClaimForm] = useState({ title: '', advanceId: '', lines: [emptyLine()] });
  const [advOpen, setAdvOpen] = useState(false);
  const [advForm, setAdvForm] = useState({ purpose: '', amount: '' });
  const [reviewing, setReviewing] = useState<Claim | null>(null);
  const [sanctioned, setSanctioned] = useState<string[]>([]);

  const load = async () => {
    const [t, c, a, m] = await Promise.all([api<ExpenseType[]>('/expense-types'), api<Claim[]>('/expense-claims'), api<Advance[]>('/advances'), api<Advance[]>('/advances?scope=mine')]);
    if (t.ok) setTypes(t.data.filter((x) => x.isActive));
    if (c.ok) setClaims(c.data);
    if (a.ok) setAdvances(a.data);
    if (m.ok) setMyAdvances(m.data);
  };
  useEffect(() => { load(); }, []);

  const done = (r: { ok: boolean }, msg: string) => {
    if (!r.ok) { showToast((r as any).error, 'error'); return false; }
    showToast(msg, 'success'); load(); return true;
  };

  const total = claimForm.lines.reduce((a, l) => a + (Number(l.amount) || 0), 0);
  const setLine = (i: number, patch: Partial<ClaimLine>) => setClaimForm({ ...claimForm, lines: claimForm.lines.map((l, j) => (j === i ? { ...l, ...patch } : l)) });
  const openAdvances = myAdvances.filter((a) => a.status === 'PAID' && a.outstanding > 0);

  const submitClaim = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api<{ id: string }>('/expense-claims', 'POST', { ...claimForm, advanceId: claimForm.advanceId || undefined, lines: claimForm.lines.map((l) => ({ ...l, amount: Number(l.amount) })) });
    if (done(r, 'Claim sent to HR.')) { setClaimOpen(false); setClaimForm({ title: '', advanceId: '', lines: [emptyLine()] }); }
  };

  const approve = async () => {
    if (!reviewing) return;
    const r = await api<{ payable: number; advanceAdjusted: number }>(`/expense-claims/${reviewing.id}`, 'PATCH', { action: 'approve', sanctioned: sanctioned.map((s) => (s === '' ? null : Number(s))) });
    if (done(r, r.ok ? `Approved. ${r.data.advanceAdjusted ? `${inr(r.data.advanceAdjusted)} settled against the advance; ` : ''}${inr(r.data.payable)} will be paid with the next payroll.` : '')) setReviewing(null);
  };

  const claimRows = isHr ? claims : claims.filter((c) => c.userId === user?.id);
  const tabs = [
    { id: 'claims', label: isHr ? 'Expense Claims' : 'My Claims', count: claimRows.filter((c) => c.status === 'PENDING').length },
    { id: 'advances', label: isHr ? 'Advances' : 'My Advances', count: (isHr ? advances : myAdvances).filter((a) => a.status === 'PENDING').length },
  ];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Expenses</h1>
          <p className="page-subtitle">Claim business expenses and request advances. Approved claims are paid tax-free with the next payroll.</p>
        </div>
        <div className="page-actions">
          <Button variant="secondary" icon={<Plus size={15} />} onClick={() => setAdvOpen(true)}>Request advance</Button>
          <Button icon={<Plus size={15} />} onClick={() => setClaimOpen(true)}>New claim</Button>
        </div>
      </div>

      <Tabs tabs={tabs} activeTab={tab} onChange={setTab} />
      <div style={{ marginTop: '1rem' }}>
        {tab === 'claims' && (
          <TableContainer>
            <Table>
              <Thead><Tr>{isHr && <Th>Employee</Th>}<Th>Claim</Th><Th style={{ textAlign: 'right' }}>Claimed</Th><Th style={{ textAlign: 'right' }}>Sanctioned</Th><Th style={{ textAlign: 'right' }}>Paid out</Th><Th>Status</Th><Th style={{ textAlign: 'right' }}> </Th></Tr></Thead>
              <Tbody>
                {claimRows.length === 0 && <Tr><Td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No expense claims yet.</Td></Tr>}
                {claimRows.map((c) => (
                  <Tr key={c.id}>
                    {isHr && <Td><div style={{ fontWeight: 500 }}>{c.employeeName}</div><div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{c.employeeCode}</div></Td>}
                    <Td><div>{c.title}</div><div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{c.lines.length} expense{c.lines.length === 1 ? '' : 's'} · {String(c.createdAt).slice(0, 10)}</div></Td>
                    <Td style={{ textAlign: 'right' }}>{inr(c.totalClaimed)}</Td>
                    <Td style={{ textAlign: 'right' }}>{inr(c.totalSanctioned)}</Td>
                    <Td style={{ textAlign: 'right' }}>{c.payable == null ? '—' : <>{inr(c.payable)}{c.advanceAdjusted > 0 && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>+ {inr(c.advanceAdjusted)} from advance</div>}</>}</Td>
                    <Td><Badge variant={variant(c.status) as any}>{cap(c.status)}</Badge></Td>
                    <Td style={{ textAlign: 'right' }}>
                      <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'flex-end' }}>
                        {isHr && c.status === 'PENDING' && c.userId !== user?.id ? (
                          <Button size="sm" variant="secondary" onClick={() => { setReviewing(c); setSanctioned(c.lines.map((l) => String(l.amount))); }}>Review</Button>
                        ) : null}
                        <Button size="sm" variant="ghost" onClick={async () => { const err = await openPrint('expense_claim', c.id); if (err) showToast(err, 'error'); }}>Print</Button>
                      </div>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}

        {tab === 'advances' && (
          <TableContainer>
            <Table>
              <Thead><Tr>{isHr && <Th>Employee</Th>}<Th>Purpose</Th><Th style={{ textAlign: 'right' }}>Amount</Th><Th style={{ textAlign: 'right' }}>Settled</Th><Th style={{ textAlign: 'right' }}>Outstanding</Th><Th>Status</Th><Th style={{ textAlign: 'right' }}> </Th></Tr></Thead>
              <Tbody>
                {(isHr ? advances : myAdvances).length === 0 && <Tr><Td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No advances yet.</Td></Tr>}
                {(isHr ? advances : myAdvances).map((a) => (
                  <Tr key={a.id}>
                    {isHr && <Td><div style={{ fontWeight: 500 }}>{a.employeeName}</div><div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{a.employeeCode}</div></Td>}
                    <Td>{a.purpose}</Td>
                    <Td style={{ textAlign: 'right' }}>{inr(a.amount)}</Td>
                    <Td style={{ textAlign: 'right' }}>{inr(a.settledAmount + a.recoveredAmount)}</Td>
                    <Td style={{ textAlign: 'right' }}>{inr(a.outstanding)}</Td>
                    <Td><Badge variant={variant(a.status) as any}>{cap(a.status)}</Badge></Td>
                    <Td style={{ textAlign: 'right' }}>
                      {isHr && a.userId !== user?.id && (
                        <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'flex-end' }}>
                          {a.status === 'PENDING' && <>
                            <Button size="sm" variant="secondary" icon={<Check size={14} />} onClick={async () => done(await api(`/advances/${a.id}`, 'PATCH', { action: 'approve' }), 'Advance approved.')}>Approve</Button>
                            <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={async () => done(await api(`/advances/${a.id}`, 'PATCH', { action: 'reject' }), 'Advance rejected.')}>Reject</Button>
                          </>}
                          {a.status === 'APPROVED' && <Button size="sm" variant="secondary" onClick={async () => done(await api(`/advances/${a.id}`, 'PATCH', { action: 'paid' }), 'Marked as paid.')}>Mark paid</Button>}
                          {a.status === 'PAID' && a.outstanding > 0 && <Button size="sm" variant="ghost" onClick={async () => done(await api<any>(`/advances/${a.id}`, 'PATCH', { action: 'recover' }), 'Outstanding amount will be deducted in next payroll.')}>Recover via payroll</Button>}
                        </div>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}
      </div>

      <Modal isOpen={claimOpen} onClose={() => setClaimOpen(false)} title="New expense claim" maxWidth="860px"
        footer={<><span style={{ marginRight: 'auto', fontSize: '0.875rem' }}>Total <strong>{inr(total)}</strong></span><Button variant="secondary" onClick={() => setClaimOpen(false)}>Cancel</Button><Button type="submit" form="claim-form">Send to HR</Button></>}>
        <form id="claim-form" onSubmit={submitClaim}>
          <div style={{ display: 'grid', gridTemplateColumns: openAdvances.length ? '2fr 1fr' : '1fr', gap: '0.75rem' }}>
            <Input label="Title" required placeholder="e.g. Mumbai client visit" value={claimForm.title} onChange={(e) => setClaimForm({ ...claimForm, title: e.target.value })} />
            {openAdvances.length > 0 && (
              <Select label="Settle against advance" options={[{ value: '', label: 'No advance' }, ...openAdvances.map((a) => ({ value: a.id, label: `${a.purpose} (${inr(a.outstanding)} left)` }))]} value={claimForm.advanceId} onChange={(e) => setClaimForm({ ...claimForm, advanceId: e.target.value })} />
            )}
          </div>
          {claimForm.lines.map((l, i) => {
            const t = types.find((x) => x.name === l.expenseType);
            return (
              <div key={i} style={{ display: 'grid', gridTemplateColumns: '1.6fr 1fr 1.4fr 0.9fr 1.2fr auto', gap: '0.5rem', alignItems: 'end' }}>
                <Select label={i === 0 ? 'Type' : undefined} required placeholder="Type" options={types.map((x) => ({ value: x.name, label: x.maxPerClaim ? `${x.name} (max ${inr(x.maxPerClaim)})` : x.name }))} value={l.expenseType} onChange={(e) => setLine(i, { expenseType: e.target.value })} />
                <Input label={i === 0 ? 'Date' : undefined} type="date" required max={today()} value={l.expenseDate} onChange={(e) => setLine(i, { expenseDate: e.target.value })} />
                <Input label={i === 0 ? 'Description' : undefined} value={l.description || ''} onChange={(e) => setLine(i, { description: e.target.value })} />
                <Input label={i === 0 ? 'Amount (₹)' : undefined} type="number" min={1} step="0.01" required value={l.amount || ''} onChange={(e) => setLine(i, { amount: Number(e.target.value) })} />
                <Input label={i === 0 ? 'Receipt link' : undefined} placeholder={t?.requiresReceipt ? 'Required' : 'Optional'} required={!!t?.requiresReceipt} value={l.receiptUrl || ''} onChange={(e) => setLine(i, { receiptUrl: e.target.value })} />
                <div className="form-group"><Button type="button" variant="ghost" size="sm" icon={<Trash2 size={14} />} disabled={claimForm.lines.length === 1} onClick={() => setClaimForm({ ...claimForm, lines: claimForm.lines.filter((_, j) => j !== i) })} aria-label="Remove" /></div>
              </div>
            );
          })}
          <Button type="button" variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setClaimForm({ ...claimForm, lines: [...claimForm.lines, emptyLine()] })}>Add expense</Button>
        </form>
      </Modal>

      <Modal isOpen={advOpen} onClose={() => setAdvOpen(false)} title="Request an advance"
        footer={<><Button variant="secondary" onClick={() => setAdvOpen(false)}>Cancel</Button><Button onClick={async () => { if (done(await api('/advances', 'POST', { purpose: advForm.purpose, amount: Number(advForm.amount) }), 'Advance requested.')) { setAdvOpen(false); setAdvForm({ purpose: '', amount: '' }); } }}>Send to HR</Button></>}>
        <Input label="Purpose" required placeholder="e.g. Client visit to Mumbai" value={advForm.purpose} onChange={(e) => setAdvForm({ ...advForm, purpose: e.target.value })} />
        <Input label="Amount (₹)" type="number" min={1} required value={advForm.amount} onChange={(e) => setAdvForm({ ...advForm, amount: e.target.value })} helperText="Settle it later by choosing it on your expense claim. Anything unused can be deducted from salary." />
      </Modal>

      <Modal isOpen={!!reviewing} onClose={() => setReviewing(null)} title={reviewing ? `${reviewing.employeeName}: ${reviewing.title}` : ''} maxWidth="760px"
        footer={<>
          <Button variant="ghost" icon={<X size={14} />} onClick={async () => { if (reviewing && done(await api(`/expense-claims/${reviewing.id}`, 'PATCH', { action: 'reject' }), 'Claim rejected.')) setReviewing(null); }}>Reject</Button>
          <Button icon={<Check size={14} />} onClick={approve}>Approve {inr(sanctioned.reduce((a, s) => a + (Number(s) || 0), 0))}</Button>
        </>}>
        {reviewing && (
          <TableContainer>
            <Table>
              <Thead><Tr><Th>Expense</Th><Th>Date</Th><Th>Receipt</Th><Th style={{ textAlign: 'right' }}>Claimed</Th><Th style={{ width: 130 }}>Sanction</Th></Tr></Thead>
              <Tbody>
                {reviewing.lines.map((l, i) => (
                  <Tr key={i}>
                    <Td><div>{l.expenseType}</div>{l.description && <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{l.description}</div>}</Td>
                    <Td>{l.expenseDate}</Td>
                    <Td>{l.receiptUrl ? <a href={l.receiptUrl} target="_blank" rel="noreferrer">View</a> : '—'}</Td>
                    <Td style={{ textAlign: 'right' }}>{inr(l.amount)}</Td>
                    <Td><input className="input" type="number" min={0} max={l.amount} step="0.01" value={sanctioned[i] ?? ''} onChange={(e) => setSanctioned(sanctioned.map((s, j) => (j === i ? e.target.value : s)))} /></Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}
      </Modal>
    </div>
  );
};

export default ExpensesPage;
