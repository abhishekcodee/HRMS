import React, { useEffect, useState } from 'react';
import { Plus, RefreshCw, Trash2, Pencil } from 'lucide-react';
import {
  Badge,
  Button,
  Card,
  CardBody,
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
import { BlockDate, LeaveTypeConfig, leaveEngineApi } from '../services/leaveEngineApi';

const FREQUENCIES = [
  { value: 'MONTHLY', label: 'Monthly' },
  { value: 'QUARTERLY', label: 'Quarterly' },
  { value: 'HALF_YEARLY', label: 'Half-yearly' },
  { value: 'YEARLY', label: 'Yearly' },
];
const ROUNDING = [
  { value: 'HALF', label: 'Nearest half day' },
  { value: 'FULL', label: 'Nearest full day' },
  { value: 'NONE', label: 'No rounding' },
];

const EMPTY: Partial<LeaveTypeConfig> = {
  code: '',
  name: '',
  color: '#6366f1',
  annualAllocation: 0,
  isLwp: false,
  allowHalfDay: true,
  maxConsecutiveDays: 0,
  applicableAfterDays: 0,
  includeHolidays: false,
  allowNegative: false,
  isCarryForward: false,
  maxCarryForward: 0,
  carryForwardExpiryDays: 0,
  isEarnedLeave: false,
  accrualFrequency: 'MONTHLY',
  rounding: 'HALF',
  allowEncashment: false,
  encashmentThreshold: 0,
  isCompensatory: false,
  noticeDays: 0,
};

const Check: React.FC<{ label: string; hint?: string; checked: boolean; disabled?: boolean; onChange: (v: boolean) => void }> = ({
  label,
  hint,
  checked,
  disabled,
  onChange,
}) => (
  <label style={{ display: 'flex', gap: '0.6rem', alignItems: 'flex-start', cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1 }}>
    <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} style={{ marginTop: 3 }} />
    <span>
      <span style={{ fontSize: '0.875rem', color: 'var(--text-primary)' }}>{label}</span>
      {hint && <span style={{ display: 'block', fontSize: '0.75rem', color: 'var(--text-muted)' }}>{hint}</span>}
    </span>
  </label>
);

function ruleSummary(t: LeaveTypeConfig): string {
  if (t.isLwp) return 'Unpaid, no balance';
  if (t.isBuiltin) return 'Balance from CL/PL/SL policy';
  const parts: string[] = [];
  if (t.isCompensatory) parts.push('Earned by working on holidays');
  if (t.annualAllocation > 0) parts.push(t.isEarnedLeave ? `${t.annualAllocation}/yr accrued ${t.accrualFrequency.toLowerCase().replace('_', '-')}` : `${t.annualAllocation} days/yr`);
  if (t.isCarryForward) parts.push(`carry forward${t.maxCarryForward ? ` up to ${t.maxCarryForward}` : ''}`);
  if (t.allowEncashment) parts.push('encashable');
  return parts.join(' · ') || 'No allocation';
}

export const LeaveSettingsPage: React.FC = () => {
  const { showToast } = useToast();
  const [tab, setTab] = useState('types');
  const [types, setTypes] = useState<LeaveTypeConfig[]>([]);
  const [blocks, setBlocks] = useState<BlockDate[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<Partial<LeaveTypeConfig> | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [blockForm, setBlockForm] = useState({ from: '', to: '', reason: '', department: '', leaveType: '' });
  const [accruing, setAccruing] = useState(false);

  const load = async () => {
    setLoading(true);
    const [t, b] = await Promise.all([leaveEngineApi.types(), leaveEngineApi.blockDates()]);
    if (t.ok) setTypes(t.data);
    else showToast(t.error, 'error');
    if (b.ok) setBlocks(b.data);
    setLoading(false);
  };

  useEffect(() => {
    load();
  }, []);

  const set = (patch: Partial<LeaveTypeConfig>) => setEditing((e) => ({ ...(e || {}), ...patch }));

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    const r = isNew ? await leaveEngineApi.createType(editing) : await leaveEngineApi.updateType(editing.code!, editing);
    setSaving(false);
    if (!r.ok) return showToast(r.error, 'error');
    showToast(`${r.data.name} saved.`, 'success');
    setEditing(null);
    load();
  };

  const addBlock = async (e: React.FormEvent) => {
    e.preventDefault();
    const r = await leaveEngineApi.addBlockDates({
      from: blockForm.from,
      to: blockForm.to || blockForm.from,
      reason: blockForm.reason,
      department: blockForm.department || undefined,
      leaveType: blockForm.leaveType || undefined,
    });
    if (!r.ok) return showToast(r.error, 'error');
    showToast(`${r.data.added} date(s) blocked.`, 'success');
    setBlockForm({ from: '', to: '', reason: '', department: '', leaveType: '' });
    load();
  };

  const removeBlock = async (id: string) => {
    const r = await leaveEngineApi.removeBlockDate(id);
    if (!r.ok) return showToast(r.error, 'error');
    setBlocks((b) => b.filter((x) => x.id !== id));
  };

  const runAccrual = async () => {
    setAccruing(true);
    const r = await leaveEngineApi.runAccrual();
    setAccruing(false);
    if (!r.ok) return showToast(r.error, 'error');
    showToast(`Allocations updated for ${r.data.employees} employee(s): ${r.data.entries} new ledger entr${r.data.entries === 1 ? 'y' : 'ies'}.`, 'success');
  };

  const e = editing || {};
  const builtin = !!e.isBuiltin;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Leave Settings</h1>
          <p className="page-subtitle">Leave types and their rules, blocked dates and allocations.</p>
        </div>
        <div className="page-actions">
          <Button variant="secondary" icon={<RefreshCw size={15} />} isLoading={accruing} onClick={runAccrual}>
            Run allocation & accrual
          </Button>
          <Button
            icon={<Plus size={15} />}
            onClick={() => {
              setIsNew(true);
              setEditing({ ...EMPTY });
            }}
          >
            New leave type
          </Button>
        </div>
      </div>

      <Tabs
        tabs={[
          { id: 'types', label: 'Leave Types', count: types.length },
          { id: 'blocks', label: 'Block Dates', count: blocks.length },
        ]}
        activeTab={tab}
        onChange={setTab}
      />

      <div style={{ marginTop: '1rem' }}>
        {tab === 'types' && (
          <TableContainer>
            <Table>
              <Thead>
                <Tr>
                  <Th>Leave type</Th>
                  <Th>Allocation</Th>
                  <Th>Rules</Th>
                  <Th>Status</Th>
                  <Th style={{ textAlign: 'right' }}> </Th>
                </Tr>
              </Thead>
              <Tbody>
                {loading && (
                  <Tr>
                    <Td colSpan={5} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>Loading…</Td>
                  </Tr>
                )}
                {!loading &&
                  types.map((t) => (
                    <Tr key={t.code}>
                      <Td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                          <span style={{ width: 10, height: 10, borderRadius: 3, background: t.color, flexShrink: 0 }} />
                          <div>
                            <div style={{ fontWeight: 500 }}>{t.name}</div>
                            <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                              {t.code}
                              {t.isBuiltin ? ' · built-in' : ''}
                            </div>
                          </div>
                        </div>
                      </Td>
                      <Td style={{ color: 'var(--text-secondary)' }}>{ruleSummary(t)}</Td>
                      <Td style={{ color: 'var(--text-secondary)', fontSize: '0.8125rem' }}>
                        {[
                          t.includeHolidays && 'Sandwich rule',
                          t.maxConsecutiveDays > 0 && `Max ${t.maxConsecutiveDays} in a row`,
                          t.applicableAfterDays > 0 && `After ${t.applicableAfterDays} days of service`,
                          t.noticeDays > 0 && `${t.noticeDays} days notice`,
                          !t.allowHalfDay && 'No half day',
                          t.allowNegative && 'Negative balance allowed',
                        ]
                          .filter(Boolean)
                          .join(' · ') || '—'}
                      </Td>
                      <Td>
                        <Badge variant={t.isActive ? 'success' : 'neutral'}>{t.isActive ? 'Active' : 'Disabled'}</Badge>
                      </Td>
                      <Td style={{ textAlign: 'right' }}>
                        <Button
                          variant="ghost"
                          size="sm"
                          icon={<Pencil size={14} />}
                          onClick={() => {
                            setIsNew(false);
                            setEditing({ ...t });
                          }}
                        >
                          Edit
                        </Button>
                      </Td>
                    </Tr>
                  ))}
              </Tbody>
            </Table>
          </TableContainer>
        )}

        {tab === 'blocks' && (
          <div style={{ display: 'grid', gap: '1rem' }}>
            <Card>
              <CardBody>
                <form onSubmit={addBlock} style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '0.75rem', alignItems: 'end' }}>
                  <Input label="From" type="date" required value={blockForm.from} onChange={(ev) => setBlockForm({ ...blockForm, from: ev.target.value })} />
                  <Input label="To (optional)" type="date" value={blockForm.to} onChange={(ev) => setBlockForm({ ...blockForm, to: ev.target.value })} />
                  <Input label="Reason" required placeholder="e.g. Year-end closing" value={blockForm.reason} onChange={(ev) => setBlockForm({ ...blockForm, reason: ev.target.value })} />
                  <Input label="Department (optional)" placeholder="All departments" value={blockForm.department} onChange={(ev) => setBlockForm({ ...blockForm, department: ev.target.value })} />
                  <Select
                    label="Leave type"
                    options={[{ value: '', label: 'All leave types' }, ...types.map((t) => ({ value: t.code, label: t.name }))]}
                    value={blockForm.leaveType}
                    onChange={(ev) => setBlockForm({ ...blockForm, leaveType: ev.target.value })}
                  />
                  <div className="form-group">
                    <Button type="submit" icon={<Plus size={15} />}>Block dates</Button>
                  </div>
                </form>
              </CardBody>
            </Card>
            <TableContainer>
              <Table>
                <Thead>
                  <Tr>
                    <Th>Date</Th>
                    <Th>Reason</Th>
                    <Th>Applies to</Th>
                    <Th style={{ textAlign: 'right' }}> </Th>
                  </Tr>
                </Thead>
                <Tbody>
                  {blocks.length === 0 && (
                    <Tr>
                      <Td colSpan={4} style={{ textAlign: 'center', color: 'var(--text-muted)' }}>No upcoming blocked dates.</Td>
                    </Tr>
                  )}
                  {blocks.map((b) => (
                    <Tr key={b.id}>
                      <Td>{b.date}</Td>
                      <Td>{b.reason}</Td>
                      <Td style={{ color: 'var(--text-secondary)' }}>
                        {b.department || 'All departments'} · {b.leaveType ? types.find((t) => t.code === b.leaveType)?.name || b.leaveType : 'All leave types'}
                      </Td>
                      <Td style={{ textAlign: 'right' }}>
                        <Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => removeBlock(b.id)} aria-label="Remove">
                          Remove
                        </Button>
                      </Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </TableContainer>
          </div>
        )}
      </div>

      <Modal
        isOpen={!!editing}
        onClose={() => setEditing(null)}
        title={isNew ? 'New leave type' : `Edit ${e.name || ''}`}
        maxWidth="720px"
        footer={
          <>
            <Button variant="secondary" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={save} isLoading={saving}>Save</Button>
          </>
        }
      >
        <div style={{ display: 'grid', gap: '1.25rem' }}>
          {builtin && (
            <p style={{ margin: 0, fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
              {e.name} is built in: its balance comes from your CL/PL/SL policy. You can change how it may be used below.
            </p>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 2fr auto', gap: '0.75rem', alignItems: 'end' }}>
            <Input label="Code" required disabled={!isNew} placeholder="ML" value={e.code || ''} onChange={(ev) => set({ code: ev.target.value.toUpperCase() })} />
            <Input label="Name" required disabled={builtin} placeholder="Maternity Leave" value={e.name || ''} onChange={(ev) => set({ name: ev.target.value })} />
            <div className="form-group">
              <label className="form-label">Colour</label>
              <input type="color" value={e.color || '#6366f1'} onChange={(ev) => set({ color: ev.target.value })} style={{ width: 44, height: 32, border: 'none', background: 'none' }} />
            </div>
          </div>

          {!builtin && (
            <section>
              <h4 style={{ fontSize: '0.875rem', margin: '0 0 0.6rem' }}>Allocation</h4>
              <div style={{ display: 'grid', gap: '0.6rem' }}>
                <Check label="Unpaid (Leave Without Pay)" hint="Counts as loss of pay in payroll; no balance." checked={!!e.isLwp} onChange={(v) => set({ isLwp: v })} />
                <Check label="Compensatory off" hint="Credited when an employee's comp-off claim for a holiday is approved." checked={!!e.isCompensatory} disabled={!!e.isLwp} onChange={(v) => set({ isCompensatory: v })} />
                {!e.isLwp && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
                    <Input label="Days per year" type="number" min={0} step={0.5} value={e.annualAllocation ?? 0} onChange={(ev) => set({ annualAllocation: Number(ev.target.value) })} helperText="Pro-rated for mid-year joiners" />
                    <Select label="Rounding" options={ROUNDING} value={e.rounding || 'HALF'} onChange={(ev) => set({ rounding: ev.target.value as any })} />
                  </div>
                )}
                {!e.isLwp && (
                  <Check label="Earned leave (accrues over the year)" hint="Credited in instalments instead of all at once." checked={!!e.isEarnedLeave} onChange={(v) => set({ isEarnedLeave: v })} />
                )}
                {!e.isLwp && e.isEarnedLeave && (
                  <Select label="Accrual frequency" options={FREQUENCIES} value={e.accrualFrequency || 'MONTHLY'} onChange={(ev) => set({ accrualFrequency: ev.target.value as any })} />
                )}
                {!e.isLwp && (
                  <Check label="Carry forward unused days to next year" checked={!!e.isCarryForward} onChange={(v) => set({ isCarryForward: v })} />
                )}
                {!e.isLwp && e.isCarryForward && (
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.75rem' }}>
                    <Input label="Max days carried (0 = all)" type="number" min={0} value={e.maxCarryForward ?? 0} onChange={(ev) => set({ maxCarryForward: Number(ev.target.value) })} />
                    <Input label="Carried days expire after (days, 0 = never)" type="number" min={0} value={e.carryForwardExpiryDays ?? 0} onChange={(ev) => set({ carryForwardExpiryDays: Number(ev.target.value) })} />
                  </div>
                )}
                {!e.isLwp && (
                  <Check label="Allow encashment" checked={!!e.allowEncashment} onChange={(v) => set({ allowEncashment: v })} />
                )}
                {!e.isLwp && e.allowEncashment && (
                  <Input label="Days that must stay in the balance" type="number" min={0} value={e.encashmentThreshold ?? 0} onChange={(ev) => set({ encashmentThreshold: Number(ev.target.value) })} />
                )}
              </div>
            </section>
          )}

          <section>
            <h4 style={{ fontSize: '0.875rem', margin: '0 0 0.6rem' }}>When it can be taken</h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '0.75rem' }}>
              <Input label="Max days in a row (0 = no limit)" type="number" min={0} value={e.maxConsecutiveDays ?? 0} onChange={(ev) => set({ maxConsecutiveDays: Number(ev.target.value) })} />
              <Input label="Usable after days of service" type="number" min={0} value={e.applicableAfterDays ?? 0} onChange={(ev) => set({ applicableAfterDays: Number(ev.target.value) })} />
              <Input label="Notice needed (days)" type="number" min={0} value={e.noticeDays ?? 0} onChange={(ev) => set({ noticeDays: Number(ev.target.value) })} />
            </div>
            <div style={{ display: 'grid', gap: '0.6rem', marginTop: '0.75rem' }}>
              <Check label="Allow half day" checked={e.allowHalfDay !== false} onChange={(v) => set({ allowHalfDay: v })} />
              <Check label="Sandwich rule" hint="Weekly offs and holidays between leave days count as leave." checked={!!e.includeHolidays} onChange={(v) => set({ includeHolidays: v })} />
              {!e.isLwp && <Check label="Allow negative balance" checked={!!e.allowNegative} onChange={(v) => set({ allowNegative: v })} />}
              {!isNew && (!builtin || e.code === 'LWP') && (
                <Check label="Active" checked={e.isActive !== false} onChange={(v) => set({ isActive: v })} />
              )}
            </div>
          </section>
        </div>
      </Modal>
    </div>
  );
};

export default LeaveSettingsPage;
