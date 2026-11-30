import React, { useEffect, useMemo, useState } from 'react';
import { Check, Plus, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import {
  Badge,
  Button,
  Input,
  Modal,
  Select,
  Table,
  TableContainer,
  Tabs,
  Tbody,
  Td,
  Th,
  Thead,
  Tr,
  useToast,
} from '../components/ui';
import { CompOffRequest, EncashmentRequest, LeaveTypeBalance, leaveEngineApi } from '../services/leaveEngineApi';

const statusVariant = (s: string) => (s === 'APPROVED' ? 'success' : s === 'REJECTED' ? 'error' : 'warning');
const statusLabel = (s: string) => s.charAt(0) + s.slice(1).toLowerCase();

/** Comp-off claims and leave encashment: employees request, HR approves. */
export const LeaveClaimsPage: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const role = String(user?.role || '').toLowerCase();
  const isHr = ['admin', 'employer', 'hr', 'super_admin'].includes(role);

  const [tab, setTab] = useState('compoff');
  const [compOffs, setCompOffs] = useState<CompOffRequest[]>([]);
  const [encash, setEncash] = useState<EncashmentRequest[]>([]);
  const [balances, setBalances] = useState<LeaveTypeBalance[]>([]);
  const [compOpen, setCompOpen] = useState(false);
  const [encOpen, setEncOpen] = useState(false);
  const [compForm, setCompForm] = useState({ workDate: '', halfDay: false, reason: '' });
  const [encForm, setEncForm] = useState({ leaveType: '', days: '' });
  const [busy, setBusy] = useState<string | null>(null);

  const load = async () => {
    const [c, e, b] = await Promise.all([leaveEngineApi.compOffs(), leaveEngineApi.encashments(), leaveEngineApi.myBalances()]);
    if (c.ok) setCompOffs(c.data);
    if (e.ok) setEncash(e.data);
    if (b.ok) setBalances(b.data);
  };

  useEffect(() => {
    load();
  }, []);

  const encashable = useMemo(() => balances.filter((b) => b.encashable > 0), [balances]);

  const submitCompOff = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const r = await leaveEngineApi.requestCompOff(compForm);
    if (!r.ok) return showToast(r.error, 'error');
    showToast('Comp-off claim sent to HR.', 'success');
    setCompOpen(false);
    setCompForm({ workDate: '', halfDay: false, reason: '' });
    load();
  };

  const submitEncash = async (ev: React.FormEvent) => {
    ev.preventDefault();
    const r = await leaveEngineApi.requestEncashment({ leaveType: encForm.leaveType, days: Number(encForm.days) });
    if (!r.ok) return showToast(r.error, 'error');
    showToast('Encashment request sent to HR.', 'success');
    setEncOpen(false);
    setEncForm({ leaveType: '', days: '' });
    load();
  };

  const review = async (kind: 'comp' | 'enc', id: string, action: 'approve' | 'reject') => {
    setBusy(id + action);
    const r = kind === 'comp' ? await leaveEngineApi.reviewCompOff(id, action) : await leaveEngineApi.reviewEncashment(id, action);
    setBusy(null);
    if (!r.ok) return showToast(r.error, 'error');
    showToast(action === 'approve' ? 'Approved.' : 'Rejected.', 'success');
    load();
  };

  const actions = (kind: 'comp' | 'enc', r: { id: string; status: string; userId: string }) =>
    isHr && r.status === 'PENDING' && r.userId !== user?.id ? (
      <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'flex-end' }}>
        <Button size="sm" variant="secondary" icon={<Check size={14} />} isLoading={busy === r.id + 'approve'} onClick={() => review(kind, r.id, 'approve')}>
          Approve
        </Button>
        <Button size="sm" variant="ghost" icon={<X size={14} />} isLoading={busy === r.id + 'reject'} onClick={() => review(kind, r.id, 'reject')}>
          Reject
        </Button>
      </div>
    ) : null;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Comp-off & Encashment</h1>
          <p className="page-subtitle">
            {isHr ? 'Review comp-off claims for work on holidays and leave encashment requests.' : 'Claim comp-off for working on a holiday, or encash spare leave.'}
          </p>
        </div>
        <div className="page-actions">
          <Button variant="secondary" icon={<Plus size={15} />} onClick={() => setCompOpen(true)}>Claim comp-off</Button>
          <Button icon={<Plus size={15} />} onClick={() => setEncOpen(true)}>Encash leave</Button>
        </div>
      </div>

      {balances.length > 0 && (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '1rem' }}>
          {balances
            .filter((b) => !b.isLwp)
            .map((b) => (
              <div key={b.code} className="card" style={{ padding: '0.6rem 0.85rem', minWidth: 140 }}>
                <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <span style={{ width: 8, height: 8, borderRadius: 2, background: b.color }} /> {b.name}
                </div>
                <div style={{ fontSize: '1.125rem', fontWeight: 600 }}>
                  {b.remaining} <span style={{ fontSize: '0.75rem', fontWeight: 400, color: 'var(--text-muted)' }}>of {b.allocated} left</span>
                </div>
              </div>
            ))}
        </div>
      )}

      <Tabs
        tabs={[
          { id: 'compoff', label: 'Comp-off claims', count: compOffs.filter((c) => c.status === 'PENDING').length },
          { id: 'encash', label: 'Encashments', count: encash.filter((c) => c.status === 'PENDING').length },
        ]}
        activeTab={tab}
        onChange={setTab}
      />

      <div style={{ marginTop: '1rem' }}>
        {tab === 'compoff' && (
          <TableContainer>
            <Table>
              <Thead>
                <Tr>
                  {isHr && <Th>Employee</Th>}
                  <Th>Day worked</Th>
                  <Th>Credit</Th>
                  <Th>Reason</Th>
                  <Th>Status</Th>
                  <Th style={{ textAlign: 'right' }}> </Th>
                </Tr>
              </Thead>
              <Tbody>
                {compOffs.length === 0 && (
                  <Tr>
                    <Td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No comp-off claims yet.</Td>
                  </Tr>
                )}
                {compOffs.map((c) => (
                  <Tr key={c.id}>
                    {isHr && (
                      <Td>
                        <div style={{ fontWeight: 500 }}>{c.employeeName}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{c.employeeCode}</div>
                      </Td>
                    )}
                    <Td>{c.workDate}</Td>
                    <Td>{c.halfDay ? '½ day' : '1 day'}</Td>
                    <Td style={{ color: 'var(--text-secondary)', maxWidth: 320 }}>{c.reason || '—'}</Td>
                    <Td><Badge variant={statusVariant(c.status) as any}>{statusLabel(c.status)}</Badge></Td>
                    <Td style={{ textAlign: 'right' }}>{actions('comp', c)}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}

        {tab === 'encash' && (
          <TableContainer>
            <Table>
              <Thead>
                <Tr>
                  {isHr && <Th>Employee</Th>}
                  <Th>Leave type</Th>
                  <Th>Days</Th>
                  <Th>Payout</Th>
                  <Th>Requested</Th>
                  <Th>Status</Th>
                  <Th style={{ textAlign: 'right' }}> </Th>
                </Tr>
              </Thead>
              <Tbody>
                {encash.length === 0 && (
                  <Tr>
                    <Td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No encashment requests yet.</Td>
                  </Tr>
                )}
                {encash.map((r) => (
                  <Tr key={r.id}>
                    {isHr && (
                      <Td>
                        <div style={{ fontWeight: 500 }}>{r.employeeName}</div>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{r.employeeCode}</div>
                      </Td>
                    )}
                    <Td>{balances.find((b) => b.code === r.leaveType)?.name || r.leaveType}</Td>
                    <Td>{r.days}</Td>
                    <Td style={{ color: 'var(--text-secondary)' }}>
                      {r.amount != null ? `₹${Math.round(r.amount).toLocaleString('en-IN')} in ${r.payrollMonth} payroll` : '—'}
                    </Td>
                    <Td style={{ color: 'var(--text-secondary)' }}>{String(r.createdAt).slice(0, 10)}</Td>
                    <Td><Badge variant={statusVariant(r.status) as any}>{statusLabel(r.status)}</Badge></Td>
                    <Td style={{ textAlign: 'right' }}>{actions('enc', r)}</Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}
      </div>

      <Modal
        isOpen={compOpen}
        onClose={() => setCompOpen(false)}
        title="Claim comp-off"
        footer={
          <>
            <Button variant="secondary" onClick={() => setCompOpen(false)}>Cancel</Button>
            <Button type="submit" form="compoff-form">Send to HR</Button>
          </>
        }
      >
        <form id="compoff-form" onSubmit={submitCompOff} style={{ display: 'grid', gap: '0.25rem' }}>
          <Input
            label="Holiday or weekly off you worked on"
            type="date"
            required
            max={new Date().toISOString().slice(0, 10)}
            value={compForm.workDate}
            onChange={(e) => setCompForm({ ...compForm, workDate: e.target.value })}
            helperText="Your attendance must be recorded for that day. Claims must be made within 90 days."
          />
          <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: '0.875rem', margin: '0.25rem 0 0.75rem' }}>
            <input type="checkbox" checked={compForm.halfDay} onChange={(e) => setCompForm({ ...compForm, halfDay: e.target.checked })} />
            I worked half a day
          </label>
          <Input label="What did you work on?" value={compForm.reason} onChange={(e) => setCompForm({ ...compForm, reason: e.target.value })} />
        </form>
      </Modal>

      <Modal
        isOpen={encOpen}
        onClose={() => setEncOpen(false)}
        title="Encash leave"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEncOpen(false)}>Cancel</Button>
            <Button type="submit" form="encash-form" disabled={encashable.length === 0}>Send to HR</Button>
          </>
        }
      >
        {encashable.length === 0 ? (
          <p style={{ margin: 0, color: 'var(--text-secondary)', fontSize: '0.875rem' }}>
            You have no leave that can be encashed right now. Only leave types your company marks as encashable count, above the minimum balance you must keep.
          </p>
        ) : (
          <form id="encash-form" onSubmit={submitEncash} style={{ display: 'grid', gap: '0.25rem' }}>
            <Select
              label="Leave type"
              required
              placeholder="Choose leave type"
              options={encashable.map((b) => ({ value: b.code, label: `${b.name} (up to ${b.encashable} days)` }))}
              value={encForm.leaveType}
              onChange={(e) => setEncForm({ ...encForm, leaveType: e.target.value })}
            />
            <Input
              label="Days"
              type="number"
              required
              min={0.5}
              step={0.5}
              max={encashable.find((b) => b.code === encForm.leaveType)?.encashable}
              value={encForm.days}
              onChange={(e) => setEncForm({ ...encForm, days: e.target.value })}
            />
          </form>
        )}
      </Modal>
    </div>
  );
};

export default LeaveClaimsPage;
