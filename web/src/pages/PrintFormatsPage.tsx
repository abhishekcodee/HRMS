import React, { useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Save } from 'lucide-react';
import { Badge, Button, useToast } from '../components/ui';
import { safeFetchJson } from '../utils/safeFetch';
import { validateTemplate } from '../utils/templateEngine';

interface Format {
  recordType: string;
  label: string;
  html: string;
  custom: boolean;
  defaultHtml: string;
}

const FIELDS: Record<string, string> = {
  LEAVE_APPLICATION: 'employee.name, employee.code, employee.department, employee.designation, leave.type, leave.from, leave.to, leave.days, leave.half_day, leave.status, leave.reason, ref, applied_on',
  EXPENSE_CLAIM: 'employee.name, employee.code, claim.title, claim.created, claim.status, claim.total_claimed, claim.total_sanctioned, claim.advance_adjusted, claim.payable, claim.lines[] (date, type, description, amount, sanctioned)',
  FULL_AND_FINAL: 'ff.employee_name, ff.employee_code, ff.joining_date, ff.last_working_date, ff.status, ff.pending_salary_days, ff.pending_salary_amount, ff.leave_encashment_days, ff.leave_encashment_amount, ff.gratuity_years, ff.gratuity_amount, ff.bonus_amount, ff.notice_recovery, ff.loan_recovery, ff.other_recovery, ff.total_earnings, ff.total_recoveries, ff.net',
  LIFECYCLE: 'employee.name, employee.code, process.kind (ONBOARDING / SEPARATION), process.date, process.done, process.total, process.tasks[] (title, owner, due, status), process.exit_interview',
};

/** Frappe-style print formats: one editable template per record type, printed on the company letterhead. */
export const PrintFormatsPage: React.FC = () => {
  const { showToast } = useToast();
  const [formats, setFormats] = useState<Format[]>([]);
  const [active, setActive] = useState('LEAVE_APPLICATION');
  const [draft, setDraft] = useState('');
  const [preview, setPreview] = useState('');
  const [saving, setSaving] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const load = async () => {
    const r = await safeFetchJson<{ success: boolean; data: Format[] }>('/api/v1/print/formats');
    if (r.ok && r.data?.success) setFormats(r.data.data);
    else showToast(r.error || 'Could not load print formats.', 'error');
  };
  useEffect(() => {
    load();
  }, []);

  const current = formats.find((f) => f.recordType === active);
  useEffect(() => {
    if (current) setDraft(current.html);
  }, [active, formats.length]);

  const error = useMemo(() => validateTemplate(draft), [draft]);

  // Live preview with sample data, rendered by the server on the real letterhead
  useEffect(() => {
    if (!current || error) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(async () => {
      const token = localStorage.getItem('hrms_token') || localStorage.getItem('token');
      const tenant = localStorage.getItem('hrms_active_tenant_id');
      const res = await fetch('/api/v1/print/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(tenant ? { 'x-tenant-id': tenant } : {}) },
        body: JSON.stringify({ recordType: active, html: draft }),
      });
      if (res.ok) setPreview(await res.text());
    }, 400);
    return () => window.clearTimeout(timer.current);
  }, [draft, active, error, current]);

  const save = async (html: string) => {
    setSaving(true);
    const r = await safeFetchJson<{ success: boolean; error?: { message?: string } }>(`/api/v1/print/formats/${active}`, { method: 'PUT', body: JSON.stringify({ html }) });
    setSaving(false);
    if (!(r.ok && r.data?.success)) return showToast(r.data?.error?.message || r.error || 'Could not save.', 'error');
    showToast(html ? 'Print format saved.' : 'Back to the default format.', 'success');
    load();
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Print Formats</h1>
          <p className="page-subtitle">How records look when printed or saved as PDF. Uses your letterhead and the smart template syntax.</p>
        </div>
        <div className="page-actions">
          {current?.custom && (
            <Button variant="secondary" icon={<RotateCcw size={14} />} onClick={() => save('')}>Reset to default</Button>
          )}
          <Button icon={<Save size={14} />} isLoading={saving} disabled={!!error} onClick={() => save(draft)}>Save</Button>
        </div>
      </div>

      <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '1rem' }}>
        {formats.map((f) => (
          <Button key={f.recordType} size="sm" variant={f.recordType === active ? 'primary' : 'secondary'} onClick={() => setActive(f.recordType)}>
            {f.label}
            {f.custom && <Badge variant="info" style={{ marginLeft: 6 }}>Custom</Badge>}
          </Button>
        ))}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1fr)', gap: '1rem' }}>
        <div className="card" style={{ padding: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
          <textarea
            className="textarea"
            spellCheck={false}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            style={{ minHeight: 520, fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, lineHeight: 1.5 }}
            aria-label="Print format template"
          />
          {error ? (
            <div style={{ background: 'var(--error-bg)', color: 'var(--error-text)', borderRadius: 8, padding: '6px 10px', fontSize: 13 }}>Template mistake: {error}</div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-muted)' }}>
              <strong>Fields:</strong> {FIELDS[active]}. Filters such as <code>| date</code>, <code>| currency</code>, <code>| words</code> and <code>{'{% if %}'}</code> / <code>{'{% for %}'}</code> work here.
            </div>
          )}
        </div>
        <div className="card" style={{ padding: 0, overflow: 'hidden', background: '#eee' }}>
          <iframe title="Preview" srcDoc={preview} style={{ width: '100%', height: 640, border: 'none' }} sandbox="allow-same-origin" />
        </div>
      </div>
    </div>
  );
};

export default PrintFormatsPage;
