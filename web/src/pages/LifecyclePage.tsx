import React, { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Plus, Trash2, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { Badge, Button, Card, CardBody, Input, Modal, Select, Tabs, useToast } from '../components/ui';
import { safeFetchJson } from '../utils/safeFetch';
import { openPrint } from '../utils/print';
import { EmployeeDbRecord, fetchEmployeesFromDb } from '../services/employeeApi';

type Kind = 'ONBOARDING' | 'SEPARATION';
interface Task { id: string; title: string; ownerRole: string; dueDate: string; status: string; notes: string | null }
interface Process {
  id: string; userId: string; employeeName: string; employeeCode: string; department: string | null; designation: string | null;
  kind: Kind; anchorDate: string; status: string; resignationDate: string | null; reason: string | null;
  exitInterview: Record<string, any> | null; reviewNote: string | null; tasks: Task[]; progress: { done: number; total: number; percent: number };
}
interface Question { key: string; label: string; type: 'choice' | 'rating' | 'text'; options?: string[] }
interface Activity { title: string; ownerRole: string; offsetDays: number }

async function api<T>(path: string, method = 'GET', body?: unknown): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const r = await safeFetchJson<{ success: boolean; data: T; error?: { message?: string } }>(`/api/v1/lifecycle${path}`, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  if (r.ok && r.data?.success) return { ok: true, data: r.data.data };
  return { ok: false, error: r.data?.error?.message || r.error || 'Request failed.' };
}

const ROLES = ['HR', 'MANAGER', 'EMPLOYEE', 'IT', 'FINANCE'];
const today = () => new Date().toISOString().slice(0, 10);
const statusLabel: Record<string, string> = { PENDING_APPROVAL: 'Awaiting HR', OPEN: 'In progress', COMPLETED: 'Completed', REJECTED: 'Rejected', CANCELLED: 'Cancelled' };
const statusVariant = (s: string) => (s === 'COMPLETED' ? 'success' : s === 'OPEN' ? 'info' : s === 'PENDING_APPROVAL' ? 'warning' : 'neutral');
const roleLabel = (r: string) => (r === 'HR' || r === 'IT' ? r : r.charAt(0) + r.slice(1).toLowerCase());

const ProgressBar: React.FC<{ percent: number }> = ({ percent }) => (
  <div style={{ height: 6, background: 'var(--bg-surface-active)', borderRadius: 99, overflow: 'hidden', minWidth: 120 }}>
    <div style={{ width: `${percent}%`, height: '100%', background: percent === 100 ? 'var(--success-text)' : 'var(--primary-500)' }} />
  </div>
);

export const LifecyclePage: React.FC = () => {
  const { user } = useAuth();
  const { showToast } = useToast();
  const role = String(user?.role || '').toLowerCase();
  const isHr = ['admin', 'employer', 'hr', 'super_admin'].includes(role);
  const isAdmin = ['admin', 'super_admin'].includes(role);

  const [tab, setTab] = useState(isHr ? 'ONBOARDING' : 'mine');
  const [processes, setProcesses] = useState<Process[]>([]);
  const [mine, setMine] = useState<Process[]>([]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [employees, setEmployees] = useState<EmployeeDbRecord[]>([]);
  const [startOpen, setStartOpen] = useState<Kind | null>(null);
  const [startForm, setStartForm] = useState({ userId: '', anchorDate: '', resignationDate: '', reason: '' });
  const [resignOpen, setResignOpen] = useState(false);
  const [resignForm, setResignForm] = useState({ lastWorkingDate: '', reason: '' });
  const [accepting, setAccepting] = useState<Process | null>(null);
  const [acceptDate, setAcceptDate] = useState('');
  const [questions, setQuestions] = useState<Question[]>([]);
  const [interviewFor, setInterviewFor] = useState<Process | null>(null);
  const [answers, setAnswers] = useState<Record<string, any>>({});
  const [templateKind, setTemplateKind] = useState<Kind>('ONBOARDING');
  const [activities, setActivities] = useState<Activity[]>([]);

  const load = async () => {
    const [all, me, q] = await Promise.all([isHr ? api<Process[]>('/processes') : Promise.resolve({ ok: true as const, data: [] as Process[] }), api<Process[]>('/processes?scope=mine'), api<Question[]>('/exit-interview/questions')]);
    if (all.ok) setProcesses(all.data);
    if (me.ok) setMine(me.data);
    if (q.ok) setQuestions(q.data);
  };
  useEffect(() => {
    load();
    if (isHr) fetchEmployeesFromDb({ status: 'active' }).then(setEmployees);
  }, []);
  useEffect(() => {
    if (tab === 'templates' && isHr) api<Activity[]>(`/templates/${templateKind}`).then((r) => r.ok && setActivities(r.data));
  }, [tab, templateKind]);

  const done = (r: { ok: boolean }, msg: string) => {
    if (!r.ok) { showToast((r as any).error, 'error'); return false; }
    showToast(msg, 'success'); load(); return true;
  };

  const toggleTask = async (t: Task) => {
    const r = await api(`/tasks/${t.id}`, 'PATCH', { status: t.status === 'DONE' ? 'PENDING' : 'DONE' });
    if (!r.ok) showToast(r.error, 'error');
    load();
  };

  const canTick = (p: Process, t: Task) => (isHr && p.userId !== user?.id) || (p.userId === user?.id && t.ownerRole === 'EMPLOYEE');

  const processCard = (p: Process) => {
    const expanded = open[p.id] ?? (p.userId === user?.id);
    const overdue = p.tasks.filter((t) => t.status === 'PENDING' && t.dueDate < today()).length;
    return (
      <Card key={p.id} style={{ marginBottom: '0.75rem' }}>
        <CardBody>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <button type="button" onClick={() => setOpen({ ...open, [p.id]: !expanded })} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', padding: 0 }} aria-label="Toggle tasks">
              {expanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
            </button>
            <div style={{ flex: 1, minWidth: 180 }}>
              <div style={{ fontWeight: 500 }}>{p.employeeName} <span style={{ color: 'var(--text-muted)', fontWeight: 400, fontSize: '0.8125rem' }}>{p.employeeCode}{p.designation ? ` · ${p.designation}` : ''}</span></div>
              <div style={{ fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                {p.kind === 'ONBOARDING' ? `Joining ${p.anchorDate}` : `Last working day ${p.anchorDate}${p.resignationDate ? ` · resigned ${p.resignationDate}` : ''}`}
                {p.reason ? ` · ${p.reason}` : ''}
              </div>
            </div>
            {p.tasks.length > 0 && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.8125rem', color: 'var(--text-muted)' }}>
                <ProgressBar percent={p.progress.percent} /> {p.progress.done}/{p.progress.total}
                {overdue > 0 && <Badge variant="error">{overdue} overdue</Badge>}
              </div>
            )}
            <Badge variant={statusVariant(p.status) as any}>{statusLabel[p.status] || p.status}</Badge>
            {isHr && p.userId !== user?.id && p.status === 'PENDING_APPROVAL' && (
              <>
                <Button size="sm" variant="secondary" icon={<Check size={14} />} onClick={() => { setAccepting(p); setAcceptDate(p.anchorDate); }}>Accept</Button>
                <Button size="sm" variant="ghost" icon={<X size={14} />} onClick={async () => done(await api(`/processes/${p.id}`, 'PATCH', { action: 'reject' }), 'Resignation rejected.')}>Reject</Button>
              </>
            )}
            {p.kind === 'SEPARATION' && p.status === 'OPEN' && !p.exitInterview && (p.userId === user?.id || isHr) && (
              <Button size="sm" variant="secondary" onClick={() => { setInterviewFor(p); setAnswers({}); }}>Exit interview</Button>
            )}
            {p.tasks.length > 0 && (
              <Button size="sm" variant="ghost" onClick={async () => { const err = await openPrint('lifecycle', p.id); if (err) showToast(err, 'error'); }}>Print</Button>
            )}
            {isHr && ['OPEN', 'PENDING_APPROVAL'].includes(p.status) && p.userId !== user?.id && (
              <Button size="sm" variant="ghost" onClick={async () => done(await api(`/processes/${p.id}`, 'PATCH', { action: 'cancel' }), 'Cancelled.')}>Cancel</Button>
            )}
          </div>
          {expanded && p.tasks.length > 0 && (
            <div style={{ marginTop: '0.75rem', borderTop: '1px solid var(--border-color)', paddingTop: '0.5rem' }}>
              {p.tasks.map((t) => (
                <label key={t.id} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.35rem 0', fontSize: '0.875rem', cursor: canTick(p, t) ? 'pointer' : 'default' }}>
                  <input type="checkbox" checked={t.status === 'DONE'} disabled={!canTick(p, t)} onChange={() => toggleTask(t)} />
                  <span style={{ flex: 1, textDecoration: t.status === 'DONE' ? 'line-through' : 'none', color: t.status === 'DONE' ? 'var(--text-muted)' : 'var(--text-primary)' }}>{t.title}</span>
                  <Badge variant="neutral">{roleLabel(t.ownerRole)}</Badge>
                  <span style={{ width: 92, textAlign: 'right', color: t.status === 'PENDING' && t.dueDate < today() ? 'var(--error-text)' : 'var(--text-muted)', fontSize: '0.8125rem' }}>{t.dueDate}</span>
                </label>
              ))}
            </div>
          )}
          {expanded && p.exitInterview && (
            <div style={{ marginTop: '0.75rem', fontSize: '0.8125rem', color: 'var(--text-secondary)', background: 'var(--bg-subtle)', borderRadius: 8, padding: '0.6rem 0.75rem' }}>
              <strong style={{ color: 'var(--text-primary)' }}>Exit interview: </strong>
              {questions.filter((q) => p.exitInterview![q.key] !== undefined).map((q) => `${q.label}: ${p.exitInterview![q.key]}`).join(' · ')}
            </div>
          )}
        </CardBody>
      </Card>
    );
  };

  const list = (kind: Kind) => {
    const rows = processes.filter((p) => p.kind === kind);
    return rows.length ? rows.map(processCard) : (
      <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '2rem 0' }}>
        {kind === 'ONBOARDING' ? 'No onboardings yet. Start one for a new joiner.' : 'No separations. Resignations employees submit will appear here.'}
      </p>
    );
  };

  const mySeparation = mine.find((p) => p.kind === 'SEPARATION' && ['OPEN', 'PENDING_APPROVAL'].includes(p.status));
  const tabs = [
    ...(isHr ? [
      { id: 'ONBOARDING', label: 'Onboarding', count: processes.filter((p) => p.kind === 'ONBOARDING' && p.status === 'OPEN').length },
      { id: 'SEPARATION', label: 'Separation', count: processes.filter((p) => p.kind === 'SEPARATION' && ['OPEN', 'PENDING_APPROVAL'].includes(p.status)).length },
    ] : []),
    { id: 'mine', label: 'Mine', count: mine.filter((p) => p.status === 'OPEN').length },
    ...(isAdmin ? [{ id: 'templates', label: 'Checklists' }] : []),
  ];

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Onboarding & Exit</h1>
          <p className="page-subtitle">Checklists for joiners and leavers, resignations and exit interviews.</p>
        </div>
        <div className="page-actions">
          {!mySeparation && <Button variant="secondary" onClick={() => setResignOpen(true)}>Resign</Button>}
          {isHr && <Button variant="secondary" icon={<Plus size={15} />} onClick={() => setStartOpen('SEPARATION')}>Start separation</Button>}
          {isHr && <Button icon={<Plus size={15} />} onClick={() => setStartOpen('ONBOARDING')}>Start onboarding</Button>}
        </div>
      </div>

      <Tabs tabs={tabs} activeTab={tab} onChange={setTab} />
      <div style={{ marginTop: '1rem' }}>
        {tab === 'ONBOARDING' && list('ONBOARDING')}
        {tab === 'SEPARATION' && list('SEPARATION')}
        {tab === 'mine' && (mine.length ? mine.map(processCard) : <p style={{ color: 'var(--text-muted)', textAlign: 'center', padding: '2rem 0' }}>Nothing here yet.</p>)}
        {tab === 'templates' && (
          <Card>
            <CardBody>
              <div style={{ display: 'flex', gap: '0.75rem', alignItems: 'end', marginBottom: '0.75rem' }}>
                <Select label="Checklist" options={[{ value: 'ONBOARDING', label: 'Onboarding (days from joining)' }, { value: 'SEPARATION', label: 'Separation (days from last working day)' }]} value={templateKind} onChange={(e) => setTemplateKind(e.target.value as Kind)} />
              </div>
              {activities.map((a, i) => (
                <div key={i} style={{ display: 'grid', gridTemplateColumns: '3fr 1fr 1fr auto', gap: '0.5rem', alignItems: 'end' }}>
                  <Input label={i === 0 ? 'Activity' : undefined} value={a.title} onChange={(e) => setActivities(activities.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} />
                  <Select label={i === 0 ? 'Owner' : undefined} options={ROLES.map((r) => ({ value: r, label: roleLabel(r) }))} value={a.ownerRole} onChange={(e) => setActivities(activities.map((x, j) => (j === i ? { ...x, ownerRole: e.target.value } : x)))} />
                  <Input label={i === 0 ? 'Due (± days)' : undefined} type="number" value={a.offsetDays} onChange={(e) => setActivities(activities.map((x, j) => (j === i ? { ...x, offsetDays: Number(e.target.value) } : x)))} />
                  <div className="form-group"><Button variant="ghost" size="sm" icon={<Trash2 size={14} />} onClick={() => setActivities(activities.filter((_, j) => j !== i))} aria-label="Remove" /></div>
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'space-between' }}>
                <Button variant="ghost" size="sm" icon={<Plus size={14} />} onClick={() => setActivities([...activities, { title: '', ownerRole: 'HR', offsetDays: 0 }])}>Add activity</Button>
                <Button onClick={async () => done(await api(`/templates/${templateKind}`, 'PUT', { activities }), 'Checklist saved. New processes will use it.')}>Save checklist</Button>
              </div>
            </CardBody>
          </Card>
        )}
      </div>

      <Modal isOpen={!!startOpen} onClose={() => setStartOpen(null)} title={startOpen === 'ONBOARDING' ? 'Start onboarding' : 'Start separation'}
        footer={<><Button variant="secondary" onClick={() => setStartOpen(null)}>Cancel</Button><Button onClick={async () => { if (done(await api('/processes', 'POST', { ...startForm, kind: startOpen }), 'Checklist created.')) { setStartOpen(null); setStartForm({ userId: '', anchorDate: '', resignationDate: '', reason: '' }); } }}>Create checklist</Button></>}>
        <Select label="Employee" required placeholder="Choose employee" options={employees.map((e) => ({ value: e.id, label: `${e.fullName} (${e.employeeId})` }))} value={startForm.userId} onChange={(e) => setStartForm({ ...startForm, userId: e.target.value })} />
        <Input label={startOpen === 'ONBOARDING' ? 'Joining date' : 'Last working day'} type="date" required value={startForm.anchorDate} onChange={(e) => setStartForm({ ...startForm, anchorDate: e.target.value })} />
        {startOpen === 'SEPARATION' && <>
          <Input label="Resignation date (optional)" type="date" value={startForm.resignationDate} onChange={(e) => setStartForm({ ...startForm, resignationDate: e.target.value })} />
          <Input label="Reason" value={startForm.reason} onChange={(e) => setStartForm({ ...startForm, reason: e.target.value })} helperText="The last working day is saved on the employee profile, so payroll pays the final month up to that day." />
        </>}
      </Modal>

      <Modal isOpen={resignOpen} onClose={() => setResignOpen(false)} title="Submit resignation"
        footer={<><Button variant="secondary" onClick={() => setResignOpen(false)}>Cancel</Button><Button onClick={async () => { if (done(await api('/resignations', 'POST', resignForm), 'Resignation sent to HR.')) { setResignOpen(false); setTab('mine'); } }}>Submit</Button></>}>
        <Input label="Proposed last working day" type="date" min={today()} required value={resignForm.lastWorkingDate} onChange={(e) => setResignForm({ ...resignForm, lastWorkingDate: e.target.value })} />
        <Input label="Reason" required value={resignForm.reason} onChange={(e) => setResignForm({ ...resignForm, reason: e.target.value })} helperText="HR confirms the final date. Your exit checklist and exit interview open once it is accepted." />
      </Modal>

      <Modal isOpen={!!accepting} onClose={() => setAccepting(null)} title={`Accept resignation: ${accepting?.employeeName || ''}`}
        footer={<><Button variant="secondary" onClick={() => setAccepting(null)}>Cancel</Button><Button onClick={async () => {
          const r = await api<{ noticeShortfallDays: number }>(`/processes/${accepting!.id}`, 'PATCH', { action: 'accept', lastWorkingDate: acceptDate });
          if (done(r, r.ok && r.data.noticeShortfallDays ? `Accepted. Notice period is ${r.data.noticeShortfallDays} day(s) short: add a Notice Pay Recovery in Additional Salary if your policy requires it.` : 'Accepted. Exit checklist created.')) setAccepting(null);
        }}>Accept</Button></>}>
        <p style={{ marginTop: 0, fontSize: '0.875rem', color: 'var(--text-secondary)' }}>{accepting?.reason}</p>
        <Input label="Confirmed last working day" type="date" value={acceptDate} onChange={(e) => setAcceptDate(e.target.value)} />
      </Modal>

      <Modal isOpen={!!interviewFor} onClose={() => setInterviewFor(null)} title="Exit interview" maxWidth="640px"
        footer={<><Button variant="secondary" onClick={() => setInterviewFor(null)}>Cancel</Button><Button onClick={async () => { if (done(await api(`/processes/${interviewFor!.id}/exit-interview`, 'POST', answers), 'Thank you, your feedback is saved.')) setInterviewFor(null); }}>Submit</Button></>}>
        {questions.map((q) => (
          <div key={q.key}>
            {q.type === 'choice' && <Select label={q.label} placeholder="Choose" options={(q.options || []).map((o) => ({ value: o, label: o }))} value={answers[q.key] || ''} onChange={(e) => setAnswers({ ...answers, [q.key]: e.target.value })} />}
            {q.type === 'rating' && (
              <div className="form-group">
                <label className="form-label">{q.label}</label>
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  {[1, 2, 3, 4, 5].map((n) => (
                    <Button key={n} type="button" size="sm" variant={answers[q.key] === n ? 'primary' : 'secondary'} onClick={() => setAnswers({ ...answers, [q.key]: n })}>{n}</Button>
                  ))}
                </div>
              </div>
            )}
            {q.type === 'text' && <Input label={q.label} value={answers[q.key] || ''} onChange={(e) => setAnswers({ ...answers, [q.key]: e.target.value })} />}
          </div>
        ))}
      </Modal>
    </div>
  );
};

export default LifecyclePage;
