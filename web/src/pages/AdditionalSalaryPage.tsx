import React, { useEffect, useMemo, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { Badge, Button, Input, Modal, Select, Table, TableContainer, Tbody, Td, Th, Thead, Tr, useToast } from '../components/ui';
import { safeFetchJson } from '../utils/safeFetch';
import { EmployeeDbRecord, fetchEmployeesFromDb } from '../services/employeeApi';

interface AdditionalSalary {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  component: string;
  type: 'EARNING' | 'DEDUCTION';
  amount: number;
  payrollMonth: string;
  isRecurring: boolean;
  toMonth: string | null;
  remarks: string | null;
  source: string;
  status: 'ACTIVE' | 'CANCELLED';
  paidMonths: string[];
}

const thisMonth = () => new Date().toISOString().slice(0, 7);
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;
const monthLabel = (m: string) => {
  const [y, mm] = m.split('-').map(Number);
  return new Date(Date.UTC(y, mm - 1, 1)).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
};

const SUGGESTIONS = ['Performance Bonus', 'Festival Bonus', 'Incentive', 'Retention Bonus', 'Notice Pay Recovery', 'Advance Recovery', 'Penalty'];

/** One-off and recurring earnings / deductions paid through payroll (Frappe-style "Additional Salary"). */
export const AdditionalSalaryPage: React.FC = () => {
  const { showToast } = useToast();
  const [month, setMonth] = useState(thisMonth());
  const [rows, setRows] = useState<AdditionalSalary[]>([]);
  const [employees, setEmployees] = useState<EmployeeDbRecord[]>([]);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [form, setForm] = useState({ employeeId: '', component: '', type: 'EARNING', amount: '', payrollMonth: thisMonth(), isRecurring: false, toMonth: '', remarks: '' });

  const load = async () => {
    const r = await safeFetchJson<{ success: boolean; data: AdditionalSalary[] }>(`/api/v1/payroll/additional-salaries?month=${month}`);
    if (r.ok && r.data?.success) setRows(r.data.data);
    else showToast(r.error || 'Could not load additional salary.', 'error');
  };

  useEffect(() => {
    load();
  }, [month]);
  useEffect(() => {
    fetchEmployeesFromDb({ status: 'active' }).then(setEmployees);
  }, []);

  const sums = useMemo(() => {
    const active = rows.filter((r) => r.status === 'ACTIVE');
    return {
      earnings: active.filter((r) => r.type === 'EARNING').reduce((a, r) => a + r.amount, 0),
      deductions: active.filter((r) => r.type === 'DEDUCTION').reduce((a, r) => a + r.amount, 0),
    };
  }, [rows]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    const r = await safeFetchJson<{ success: boolean; error?: { message?: string } }>('/api/v1/payroll/additional-salaries', {
      method: 'POST',
      body: JSON.stringify({ ...form, amount: Number(form.amount), toMonth: form.isRecurring ? form.toMonth || null : null }),
    });
    setSaving(false);
    if (!(r.ok && r.data?.success)) return showToast(r.data?.error?.message || r.error || 'Could not save.', 'error');
    showToast(`${form.component} added for ${monthLabel(form.payrollMonth)} payroll.`, 'success');
    setOpen(false);
    setForm({ ...form, employeeId: '', component: '', amount: '', remarks: '', isRecurring: false, toMonth: '' });
    load();
  };

  const cancel = async (id: string) => {
    const r = await safeFetchJson<{ success: boolean; error?: { message?: string } }>(`/api/v1/payroll/additional-salaries/${id}/cancel`, { method: 'PATCH' });
    if (!(r.ok && r.data?.success)) return showToast(r.data?.error?.message || r.error || 'Could not cancel.', 'error');
    load();
  };

  const statusOf = (r: AdditionalSalary) => {
    if (r.status === 'CANCELLED') return <Badge variant="neutral">Cancelled</Badge>;
    if (r.paidMonths.includes(month)) return <Badge variant="success">Paid</Badge>;
    if (!r.isRecurring && r.paidMonths.length) return <Badge variant="success">Paid {monthLabel(r.paidMonths[0])}</Badge>;
    return <Badge variant="warning">Due</Badge>;
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Additional Salary</h1>
          <p className="page-subtitle">Bonuses, incentives, leave encashment and recoveries paid through payroll.</p>
        </div>
        <div className="page-actions">
          <input type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} style={{ width: 160 }} aria-label="Payroll month" />
          <Button icon={<Plus size={15} />} onClick={() => setOpen(true)}>Add</Button>
        </div>
      </div>

      <div className="stat-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', marginBottom: '1rem' }}>
        <div className="stat-card">
          <div className="stat-title">Earnings in {monthLabel(month)}</div>
          <div className="stat-value" style={{ color: 'var(--success-text)' }}>{inr(sums.earnings)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-title">Deductions in {monthLabel(month)}</div>
          <div className="stat-value" style={{ color: 'var(--error-text)' }}>{inr(sums.deductions)}</div>
        </div>
        <div className="stat-card">
          <div className="stat-title">Entries</div>
          <div className="stat-value">{rows.length}</div>
        </div>
      </div>

      <TableContainer>
        <Table>
          <Thead>
            <Tr>
              <Th>Employee</Th>
              <Th>Component</Th>
              <Th>Type</Th>
              <Th style={{ textAlign: 'right' }}>Amount</Th>
              <Th>Months</Th>
              <Th>Status</Th>
              <Th style={{ textAlign: 'right' }}> </Th>
            </Tr>
          </Thead>
          <Tbody>
            {rows.length === 0 && (
              <Tr>
                <Td colSpan={7} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>Nothing extra in {monthLabel(month)} payroll.</Td>
              </Tr>
            )}
            {rows.map((r) => (
              <Tr key={r.id}>
                <Td>
                  <div style={{ fontWeight: 500 }}>{r.employeeName}</div>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{r.employeeCode}</div>
                </Td>
                <Td>
                  <div>{r.component}</div>
                  {(r.remarks || r.source === 'LEAVE_ENCASHMENT') && (
                    <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{r.source === 'LEAVE_ENCASHMENT' ? 'From approved leave encashment · ' : ''}{r.remarks}</div>
                  )}
                </Td>
                <Td><Badge variant={r.type === 'EARNING' ? 'success' : 'error'}>{r.type === 'EARNING' ? 'Earning' : 'Deduction'}</Badge></Td>
                <Td style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{inr(r.amount)}</Td>
                <Td style={{ color: 'var(--text-secondary)' }}>
                  {r.isRecurring ? `Every month from ${monthLabel(r.payrollMonth)}${r.toMonth ? ` to ${monthLabel(r.toMonth)}` : ''}` : monthLabel(r.payrollMonth)}
                </Td>
                <Td>{statusOf(r)}</Td>
                <Td style={{ textAlign: 'right' }}>
                  {r.status === 'ACTIVE' && (r.isRecurring || r.paidMonths.length === 0) && (
                    <Button variant="ghost" size="sm" icon={<X size={14} />} onClick={() => cancel(r.id)}>
                      {r.isRecurring ? 'Stop' : 'Cancel'}
                    </Button>
                  )}
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      </TableContainer>

      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title="Add earning or deduction"
        footer={
          <>
            <Button variant="secondary" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" form="addl-form" isLoading={saving}>Save</Button>
          </>
        }
      >
        <form id="addl-form" onSubmit={save} style={{ display: 'grid', gap: '0.1rem' }}>
          <Select
            label="Employee"
            required
            placeholder="Choose employee"
            options={employees.map((e) => ({ value: e.id, label: `${e.fullName} (${e.employeeId})` }))}
            value={form.employeeId}
            onChange={(e) => setForm({ ...form, employeeId: e.target.value })}
          />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
            <Select
              label="Type"
              options={[{ value: 'EARNING', label: 'Earning (paid)' }, { value: 'DEDUCTION', label: 'Deduction (recovered)' }]}
              value={form.type}
              onChange={(e) => setForm({ ...form, type: e.target.value })}
            />
            <Input label="Amount (₹)" type="number" required min={1} step="0.01" value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value })} />
          </div>
          <Input label="Component" required list="addl-suggestions" placeholder="e.g. Performance Bonus" value={form.component} onChange={(e) => setForm({ ...form, component: e.target.value })} />
          <datalist id="addl-suggestions">
            {SUGGESTIONS.map((s) => <option key={s} value={s} />)}
          </datalist>
          <Input label="Payroll month" type="month" required value={form.payrollMonth} onChange={(e) => setForm({ ...form, payrollMonth: e.target.value })} />
          <label style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', fontSize: '0.875rem', margin: '0 0 0.75rem' }}>
            <input type="checkbox" checked={form.isRecurring} onChange={(e) => setForm({ ...form, isRecurring: e.target.checked })} />
            Repeat every month
          </label>
          {form.isRecurring && (
            <Input label="Until (leave empty to keep going)" type="month" value={form.toMonth} onChange={(e) => setForm({ ...form, toMonth: e.target.value })} />
          )}
          <Input label="Note (optional)" value={form.remarks} onChange={(e) => setForm({ ...form, remarks: e.target.value })} />
          <p style={{ margin: 0, fontSize: '0.75rem', color: 'var(--text-muted)' }}>
            Earnings are taxable and shown on the payslip under this name. A one-off entry is paid in the first payroll run for its month or later.
          </p>
        </form>
      </Modal>
    </div>
  );
};

export default AdditionalSalaryPage;
