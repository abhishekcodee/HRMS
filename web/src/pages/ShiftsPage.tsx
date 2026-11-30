import React, { useEffect, useState } from 'react';
import { Check, Pencil, Plus, RefreshCw, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Badge, Button, Input, Modal, Select, Table, TableContainer, Tabs, Tbody, Td, Th, Thead, Tr, useToast } from '../components/ui';
import { safeFetchJson } from '../utils/safeFetch';
import { EmployeeDbRecord, fetchEmployeesFromDb } from '../services/employeeApi';

interface ShiftType {
  id: string;
  name: string;
  startTime: string;
  endTime: string;
  lateGraceMinutes: number;
  earlyExitGraceMinutes: number;
  halfDayBelowHours: number;
  absentBelowHours: number;
  checkinBeforeMinutes: number;
  checkoutAfterMinutes: number;
  color: string;
  isDefault: boolean;
  isActive: boolean;
}
interface Assignment {
  id: string;
  employeeName: string;
  employeeCode: string;
  shiftName: string;
  startTime: string;
  endTime: string;
  startDate: string;
  endDate: string | null;
  status: string;
  source: string;
}
interface Req {
  id: string;
  userId: string;
  employeeName: string;
  employeeCode: string;
  shiftName?: string;
  requestType?: string;
  fromDate: string;
  toDate: string;
  reason: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
}

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const r = await safeFetchJson<{ success: boolean; data: T; error?: { message?: string } }>(`/api/v1/attendance${path}`, {
    method,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (r.ok && r.data?.success) return { ok: true, data: r.data.data };
  return { ok: false, error: r.data?.error?.message || r.error || 'Request failed.' };
}

const NEW_SHIFT = { name: '', startTime: '09:00', endTime: '18:00', lateGraceMinutes: 15, earlyExitGraceMinutes: 15, halfDayBelowHours: 6, absentBelowHours: 3, checkinBeforeMinutes: 60, checkoutAfterMinutes: 180, isDefault: false, isActive: true };
const statusVariant = (s: string) => (s === 'APPROVED' || s === 'ACTIVE' ? 'success' : s === 'REJECTED' || s === 'CANCELLED' ? 'neutral' : 'warning');
const cap = (s: string) => s.charAt(0) + s.slice(1).toLowerCase().replace(/_/g, ' ');
const night = (s: { startTime: string; endTime: string }) => s.endTime <= s.startTime;

export const ShiftsPage: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const role = String(user?.role || '').toLowerCase();
  const isHr = ['admin', 'employer', 'hr', 'super_admin'].includes(role);
  const isAdmin = ['admin', 'super_admin'].includes(role);

  const [tab, setTab] = useState(isHr ? 'types' : 'requests');
  const [types, setTypes] = useState<ShiftType[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [shiftReqs, setShiftReqs] = useState<Req[]>([]);
  const [attReqs, setAttReqs] = useState<Req[]>([]);
  const [myShift, setMyShift] = useState<ShiftType | null>(null);
  const [employees, setEmployees] = useState<EmployeeDbRecord[]>([]);
  const [editing, setEditing] = useState<any>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [assignForm, setAssignForm] = useState({ userIds: [] as string[], shiftTypeId: '', startDate: '', endDate: '' });
  const [reqOpen, setReqOpen] = useState<'shift' | 'attendance' | null>(null);
  const [reqForm, setReqForm] = useState({ shiftTypeId: '', requestType: 'WORK_FROM_HOME', fromDate: '', toDate: '', reason: '' });
  const [recompute, setRecompute] = useState({ from: '', to: '' });

  const load = async () => {
    const [t, a, s, r, m] = await Promise.all([
      api<ShiftType[]>('/shift-types'),
      api<Assignment[]>('/shift-assignments'),
      api<Req[]>('/shift-requests'),
      api<Req[]>('/attendance-requests'),
      api<ShiftType | null>('/my-shift'),
    ]);
    if (t.ok) setTypes(t.data);
    if (a.ok) setAssignments(a.data);
    if (s.ok) setShiftReqs(s.data);
    if (r.ok) setAttReqs(r.data);
    if (m.ok) setMyShift(m.data);
  };

  useEffect(() => {
    load();
    if (isHr) fetchEmployeesFromDb({ status: 'active' }).then(setEmployees);
  }, []);

  const done = (r: { ok: boolean; error?: string }, msg: string) => {
    if (!r.ok) {
      showToast((r as any).error, 'error');
      return false;
    }
    showToast(msg, 'success');
    load();
    return true;
  };

  const saveShift = async () => {
    const r = editing.id ? await api(`/shift-types/${editing.id}`, 'PUT', editing) : await api('/shift-types', 'POST', editing);
    if (done(r, `${editing.name} saved.`)) setEditing(null);
  };

  const saveAssign = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await api<{ created: number }>('/shift-assignments', 'POST', { ...assignForm, endDate: assignForm.endDate || null });
    if (done(r, r.ok ? `Shift assigned to ${r.data.created} employee(s).` : '')) setAssignOpen(false);
  };

  const sendRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = reqOpen === 'shift' ? await api('/shift-requests', 'POST', reqForm) : await api('/attendance-requests', 'POST', reqForm);
    if (done(r, 'Request sent to HR.')) setReqOpen(null);
  };

  const review = async (kind: 'shift' | 'attendance', id: string, action: 'approve' | 'reject') => {
    const r = await api<any>(`/${kind}-requests/${id}`, 'PATCH', { action });
    done(r, action === 'approve' ? (kind === 'attendance' && r.ok ? `Approved: ${r.data.marked} day(s) marked.` : 'Approved.') : 'Rejected.');
  };

  const actions = (kind: 'shift' | 'attendance', r: Req) =>
    isHr && r.status === 'PENDING' && r.userId !== user?.id ? (
      <div style={{ display: 'flex', gap: '0.35rem', justifyContent: 'flex-end' }}>
        <Button size="sm" variant="secondary" icon={<Check size={14} />} onClick={() => review(kind, r.id, 'approve')}>Approve</Button>
        <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={() => review(kind, r.id, 'reject')}>Reject</Button>
      </div>
    ) : null;

  const reqTable = (kind: 'shift' | 'attendance', rows: Req[]) => (
    <TableContainer>
      <Table>
        <Thead>
          <Tr>
            {isHr && <Th>Employee</Th>}
            <Th>{kind === 'shift' ? 'Shift' : 'Type'}</Th>
            <Th>Dates</Th>
            <Th>Reason</Th>
            <Th>Status</Th>
            <Th style={{ textAlign: 'right' }}> </Th>
          </Tr>
        </Thead>
        <Tbody>
          {rows.length === 0 && (
            <Tr>
              <Td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No requests yet.</Td>
            </Tr>
          )}
          {rows.map((r) => (
            <Tr key={r.id}>
              {isHr && (
                <Td>
                  <div style={{ fontWeight: 500 }}>{r.employeeName}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{r.employeeCode}</div>
                </Td>
              )}
              <Td>{kind === 'shift' ? r.shiftName : cap(r.requestType || '')}</Td>
              <Td>{r.fromDate === r.toDate ? r.fromDate : `${r.fromDate} → ${r.toDate}`}</Td>
              <Td style={{ color: 'var(--text-secondary)', maxWidth: 280 }}>{r.reason || '—'}</Td>
              <Td><Badge variant={statusVariant(r.status) as any}>{cap(r.status)}</Badge></Td>
              <Td style={{ textAlign: 'right' }}>{actions(kind, r)}</Td>
            </Tr>
          ))}
        </Tbody>
      </Table>
    </TableContainer>
  );

  const e = editing || {};
  const tabs = [
    ...(isHr ? [{ id: 'types', label: 'Shift Types', count: types.length }, { id: 'assignments', label: 'Assignments', count: assignments.filter((a) => a.status === 'ACTIVE').length }] : []),
    { id: 'requests', label: isHr ? 'Shift Requests' : 'My Shift Requests', count: shiftReqs.filter((r) => r.status === 'PENDING').length },
    { id: 'attendance', label: isHr ? 'On Duty / WFH' : 'My On Duty / WFH', count: attReqs.filter((r) => r.status === 'PENDING').length },
  ];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Shifts & Attendance Requests</h1>
          <p className="page-subtitle">
            {myShift
              ? `Your shift today: ${myShift.name}, ${myShift.startTime}–${myShift.endTime}${night(myShift) ? ' (night)' : ''}.`
              : 'Shift timings decide late marks, early exits, half days and overtime.'}
          </p>
        </div>
        <div className="page-actions">
          <Button variant="secondary" icon={<Plus size={15} />} onClick={() => { setReqForm({ ...reqForm, requestType: 'WORK_FROM_HOME' }); setReqOpen('attendance'); }}>On duty / WFH</Button>
          <Button variant="secondary" icon={<Plus size={15} />} onClick={() => setReqOpen('shift')}>Request shift</Button>
          {isHr && <Button icon={<Plus size={15} />} onClick={() => setAssignOpen(true)}>Assign shift</Button>}
        </div>
      </div>

      <Tabs tabs={tabs} activeTab={tab} onChange={setTab} />

      <div style={{ marginTop: '1rem' }}>
        {tab === 'types' && isHr && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'end', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.75rem' }}>
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'end', flexWrap: 'wrap' }}>
                <Input label="Recompute from" type="date" value={recompute.from} onChange={(ev) => setRecompute({ ...recompute, from: ev.target.value })} />
                <Input label="to" type="date" value={recompute.to} onChange={(ev) => setRecompute({ ...recompute, to: ev.target.value })} />
                <div className="form-group">
                  <Button variant="secondary" icon={<RefreshCw size={14} />} onClick={async () => done(await api<any>('/recompute', 'POST', recompute), 'Attendance recomputed from punches.')}>Recompute</Button>
                </div>
              </div>
              {isAdmin && <Button icon={<Plus size={15} />} onClick={() => setEditing({ ...NEW_SHIFT })}>New shift</Button>}
            </div>
            <TableContainer>
              <Table>
                <Thead>
                  <Tr>
                    <Th>Shift</Th>
                    <Th>Timing</Th>
                    <Th>Grace (late / early)</Th>
                    <Th>Half day / absent below</Th>
                    <Th>Status</Th>
                    <Th style={{ textAlign: 'right' }}> </Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {types.length === 0 && (
                    <Tr>
                      <Td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No shifts yet: the company-wide timings in Settings apply to everyone.</Td>
                    </Tr>
                  )}
                  {types.map((t) => (
                    <Tr key={t.id}>
                      <Td>
                        <span style={{ fontWeight: 500 }}>{t.name}</span>
                        {t.isDefault && <Badge variant="info" style={{ marginLeft: 8 }}>Default</Badge>}
                      </Td>
                      <Td>{t.startTime} – {t.endTime}{night(t) ? ' (next day)' : ''}</Td>
                      <Td style={{ color: 'var(--text-secondary)' }}>{t.lateGraceMinutes} / {t.earlyExitGraceMinutes} min</Td>
                      <Td style={{ color: 'var(--text-secondary)' }}>{t.halfDayBelowHours} h / {t.absentBelowHours} h</Td>
                      <Td><Badge variant={t.isActive ? 'success' : 'neutral'}>{t.isActive ? 'Active' : 'Disabled'}</Badge></Td>
                      <Td style={{ textAlign: 'right' }}>
                        {isAdmin && <Button variant="ghost" size="sm" icon={<Pencil size={14} />} onClick={() => setEditing({ ...t })}>Edit</Button>}
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </TableContainer>
          </>
        )}

        {tab === 'assignments' && isHr && (
          <TableContainer>
            <Table>
              <Thead>
                <Tr>
                  <Th>Employee</Th>
                  <Th>Shift</Th>
                  <Th>From</Th>
                  <Th>To</Th>
                  <Th>Status</Th>
                  <Th style={{ textAlign: 'right' }}> </Th>
                </Tr>
              </Thead>
              <Tbody>
                {assignments.length === 0 && (
                  <Tr>
                    <Td colSpan={6} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No assignments: employees follow their profile shift or the default shift.</Td>
                  </Tr>
                )}
                {assignments.map((a) => (
                  <Tr key={a.id}>
                    <Td>
                      <div style={{ fontWeight: 500 }}>{a.employeeName}</div>
                      <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{a.employeeCode}</div>
                    </Td>
                    <Td>{a.shiftName} <span style={{ color: 'var(--text-muted)', fontSize: '0.8125rem' }}>({a.startTime}–{a.endTime})</span></Td>
                    <Td>{a.startDate}</Td>
                    <Td>{a.endDate || 'Ongoing'}</Td>
                    <Td><Badge variant={statusVariant(a.status) as any}>{cap(a.status)}{a.source === 'REQUEST' ? ' · requested' : ''}</Badge></Td>
                    <Td style={{ textAlign: 'right' }}>
                      {a.status === 'ACTIVE' && (
                        <Button variant="ghost" size="sm" icon={<X size={14} />} onClick={async () => done(await api(`/shift-assignments/${a.id}/cancel`, 'PATCH'), 'Assignment cancelled.')}>Cancel</Button>
                      )}
                    </Td>
                  </Tr>
                ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}

        {tab === 'requests' && reqTable('shift', shiftReqs)}
        {tab === 'attendance' && reqTable('attendance', attReqs)}
      </div>

      <Modal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        title={e.id ? `Edit ${e.name}` : 'New shift'}
        maxWidth="640px"
        footer={<><Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button><Button onClick={saveShift}>Save</Button></>}
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '0 0.75rem' }}>
          <Input label="Name" required value={e.name || ''} onChange={(ev) => setEditing({ ...e, name: ev.target.value })} />
          <Input label="Starts" type="time" required value={e.startTime || ''} onChange={(ev) => setEditing({ ...e, startTime: ev.target.value })} />
          <Input label="Ends" type="time" required value={e.endTime || ''} onChange={(ev) => setEditing({ ...e, endTime: ev.target.value })} helperText={e.startTime && e.endTime && e.endTime <= e.startTime ? 'Ends the next day (night shift)' : undefined} />
          <Input label="Late grace (min)" type="number" min={0} value={e.lateGraceMinutes ?? 15} onChange={(ev) => setEditing({ ...e, lateGraceMinutes: Number(ev.target.value) })} />
          <Input label="Early exit grace (min)" type="number" min={0} value={e.earlyExitGraceMinutes ?? 15} onChange={(ev) => setEditing({ ...e, earlyExitGraceMinutes: Number(ev.target.value) })} />
          <Input label="Half day if worked under (h)" type="number" min={0} step={0.5} value={e.halfDayBelowHours ?? 6} onChange={(ev) => setEditing({ ...e, halfDayBelowHours: Number(ev.target.value) })} />
          <Input label="Absent if worked under (h)" type="number" min={0} step={0.5} value={e.absentBelowHours ?? 3} onChange={(ev) => setEditing({ ...e, absentBelowHours: Number(ev.target.value) })} />
          <Input label="Count punches from (min before start)" type="number" min={0} value={e.checkinBeforeMinutes ?? 60} onChange={(ev) => setEditing({ ...e, checkinBeforeMinutes: Number(ev.target.value) })} />
          <Input label="Until (min after end)" type="number" min={0} value={e.checkoutAfterMinutes ?? 180} onChange={(ev) => setEditing({ ...e, checkoutAfterMinutes: Number(ev.target.value) })} />
        </div>
        <div style={{ display: 'flex', gap: '1.25rem', fontSize: '0.875rem' }}>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={!!e.isDefault} onChange={(ev) => setEditing({ ...e, isDefault: ev.target.checked })} /> Default shift for everyone</label>
          <label style={{ display: 'flex', gap: 6, alignItems: 'center' }}><input type="checkbox" checked={e.isActive !== false} onChange={(ev) => setEditing({ ...e, isActive: ev.target.checked })} /> Active</label>
        </div>
      </Modal>

      <Modal
        isOpen={assignOpen}
        onClose={() => setAssignOpen(false)}
        title="Assign shift"
        footer={<><Button variant="secondary" onClick={() => setAssignOpen(false)}>Cancel</Button><Button type="submit" form="assign-form">Assign</Button></>}
      >
        <form id="assign-form" onSubmit={saveAssign}>
          <Select label="Shift" required placeholder="Choose shift" options={types.filter((t) => t.isActive).map((t) => ({ value: t.id, label: `${t.name} (${t.startTime}–${t.endTime})` }))} value={assignForm.shiftTypeId} onChange={(ev) => setAssignForm({ ...assignForm, shiftTypeId: ev.target.value })} />
          <div className="form-group">
            <label className="form-label">Employees ({assignForm.userIds.length} selected)</label>
            <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: 8, padding: '0.35rem 0.6rem' }}>
              {employees.map((emp) => (
                <label key={emp.id} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: '0.875rem', padding: '0.2rem 0' }}>
                  <input
                    type="checkbox"
                    checked={assignForm.userIds.includes(emp.id)}
                    onChange={(ev) => setAssignForm({ ...assignForm, userIds: ev.target.checked ? [...assignForm.userIds, emp.id] : assignForm.userIds.filter((x) => x !== emp.id) })}
                  />
                  {emp.fullName} <span style={{ color: 'var(--text-muted)' }}>{emp.employeeId} · {emp.departmentName || '—'}</span>
                </label>
              ))}
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <Input label="From" type="date" required value={assignForm.startDate} onChange={(ev) => setAssignForm({ ...assignForm, startDate: ev.target.value })} />
            <Input label="To (empty = ongoing)" type="date" value={assignForm.endDate} onChange={(ev) => setAssignForm({ ...assignForm, endDate: ev.target.value })} />
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={!!reqOpen}
        onClose={() => setReqOpen(null)}
        title={reqOpen === 'shift' ? 'Request a shift' : 'On duty / work from home'}
        footer={<><Button variant="secondary" onClick={() => setReqOpen(null)}>Cancel</Button><Button type="submit" form="req-form">Send to HR</Button></>}
      >
        <form id="req-form" onSubmit={sendRequest}>
          {reqOpen === 'shift' ? (
            <Select label="Shift" required placeholder="Choose shift" options={types.filter((t) => t.isActive).map((t) => ({ value: t.id, label: `${t.name} (${t.startTime}–${t.endTime})` }))} value={reqForm.shiftTypeId} onChange={(ev) => setReqForm({ ...reqForm, shiftTypeId: ev.target.value })} />
          ) : (
            <Select label="Type" options={[{ value: 'WORK_FROM_HOME', label: 'Work from home' }, { value: 'ON_DUTY', label: 'On duty (client visit, travel…)' }]} value={reqForm.requestType} onChange={(ev) => setReqForm({ ...reqForm, requestType: ev.target.value })} />
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <Input label="From" type="date" required value={reqForm.fromDate} onChange={(ev) => setReqForm({ ...reqForm, fromDate: ev.target.value })} />
            <Input label="To" type="date" required value={reqForm.toDate} onChange={(ev) => setReqForm({ ...reqForm, toDate: ev.target.value })} />
          </div>
          <Input label="Reason" required={reqOpen === 'attendance'} value={reqForm.reason} onChange={(ev) => setReqForm({ ...reqForm, reason: ev.target.value })} />
          {reqOpen === 'attendance' && <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text-muted)' }}>Once approved, those working days count as present in attendance and payroll.</p>}
        </form>
      </Modal>
    </div>
  );
};

export default ShiftsPage;
