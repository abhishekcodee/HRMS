/**
 * Print formats (modelled on Frappe print formats): an editable smart template per record type,
 * rendered with the company letterhead into a printable HTML page (Print / Save as PDF in the browser).
 *
 *   GET  /api/v1/print/formats?recordType=        list (HR)
 *   PUT  /api/v1/print/formats/:recordType        save custom format (admin); empty html = back to default
 *   POST /api/v1/print/preview                    render a format with sample data (HR)
 *   GET  /api/v1/print/:recordType/:id            printable HTML for a record (HR of the company, or the record's employee)
 */
import { Router, Response } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { pool } from '../../database/index.js';
import { AuthRequest, requireRole } from '../../middleware/authMiddleware.js';
import { getTenantId } from '../../middleware/tenantMiddleware.js';
import { isHr, requireHr } from '../../security/accessControl.js';
import { renderTemplate, validateTemplate, escapeHtml } from './templateEngine.js';
import { salaryBreakup } from './documentData.js';

export const RECORD_TYPES = {
  LEAVE_APPLICATION: 'Leave Application',
  EXPENSE_CLAIM: 'Expense Claim',
  FULL_AND_FINAL: 'Full & Final Settlement',
  LIFECYCLE: 'Onboarding / Exit Checklist',
  JOB_OFFER: 'Job Offer Letter',
} as const;
export type RecordType = keyof typeof RECORD_TYPES;

const STYLE = `
<style>
  .pf { font-family: Inter, 'Segoe UI', Arial, sans-serif; font-size: 13px; color: #171717; line-height: 1.5; }
  .pf h1 { font-size: 20px; margin: 0 0 4px; } .pf h2 { font-size: 14px; margin: 18px 0 6px; }
  .pf .muted { color: #6b6b6b; } .pf .right { text-align: right; }
  .pf table { width: 100%; border-collapse: collapse; margin-top: 6px; }
  .pf th, .pf td { border: 1px solid #e2e2e2; padding: 6px 8px; text-align: left; vertical-align: top; }
  .pf th { background: #f6f6f6; font-weight: 600; }
  .pf .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 4px 24px; }
  .pf .sign { display: flex; justify-content: space-between; margin-top: 48px; }
  .pf .sign div { border-top: 1px solid #999; padding-top: 4px; min-width: 180px; text-align: center; }
</style>`;

export const DEFAULT_FORMATS: Record<RecordType, string> = {
  LEAVE_APPLICATION: `<div class="pf">
<h1>Leave Application</h1>
<div class="muted">Ref {{ ref }} · Applied on {{ applied_on | date }}</div>
<h2>Employee</h2>
<div class="grid">
  <div>Name: <strong>{{ employee.name }}</strong></div><div>Employee ID: {{ employee.code }}</div>
  <div>Department: {{ employee.department | default("—") }}</div><div>Designation: {{ employee.designation | default("—") }}</div>
</div>
<h2>Leave</h2>
<table>
  <tr><th>Type</th><th>From</th><th>To</th><th>Days</th><th>Status</th></tr>
  <tr><td>{{ leave.type }}</td><td>{{ leave.from | date }}</td><td>{{ leave.to | date }}</td>
      <td>{{ leave.days }}{% if leave.half_day %} (half day){% endif %}</td><td>{{ leave.status | title }}</td></tr>
</table>
<p><strong>Reason:</strong> {{ leave.reason | default("—") }}</p>
{% if leave.balance_after != none %}<p class="muted">Balance left after this leave: {{ leave.balance_after }} day(s)</p>{% endif %}
<div class="sign"><div>Employee</div><div>Reporting Manager</div><div>HR</div></div>
</div>`,
  EXPENSE_CLAIM: `<div class="pf">
<h1>Expense Claim</h1>
<div class="muted">{{ claim.title }} · Submitted {{ claim.created | date }} · {{ claim.status | title }}</div>
<h2>Employee</h2>
<div class="grid"><div>Name: <strong>{{ employee.name }}</strong></div><div>Employee ID: {{ employee.code }}</div></div>
<h2>Expenses</h2>
<table>
  <tr><th>#</th><th>Date</th><th>Type</th><th>Description</th><th class="right">Claimed</th><th class="right">Sanctioned</th></tr>
  {% for l in claim.lines %}
  <tr><td>{{ loop.index }}</td><td>{{ l.date | date }}</td><td>{{ l.type }}</td><td>{{ l.description | default("") }}</td>
      <td class="right">{{ l.amount | currency(2) }}</td><td class="right">{% if l.sanctioned != none %}{{ l.sanctioned | currency(2) }}{% else %}—{% endif %}</td></tr>
  {% endfor %}
  <tr><th colspan="4" class="right">Total</th><th class="right">{{ claim.total_claimed | currency(2) }}</th>
      <th class="right">{% if claim.total_sanctioned != none %}{{ claim.total_sanctioned | currency(2) }}{% else %}—{% endif %}</th></tr>
</table>
{% if claim.advance_adjusted > 0 %}<p>Settled against advance: {{ claim.advance_adjusted | currency(2) }}</p>{% endif %}
{% if claim.payable != none %}<p><strong>Paid with payroll: {{ claim.payable | currency(2) }}</strong> ({{ claim.payable | words }})</p>{% endif %}
<div class="sign"><div>Employee</div><div>Approved by</div></div>
</div>`,
  FULL_AND_FINAL: `<div class="pf">
<h1>Full &amp; Final Settlement</h1>
<div class="muted">{{ ff.status | title }} · Prepared {{ ff.created | date }}</div>
<h2>Employee</h2>
<div class="grid">
  <div>Name: <strong>{{ ff.employee_name }}</strong></div><div>Employee ID: {{ ff.employee_code }}</div>
  <div>Date of joining: {{ ff.joining_date | date }}</div><div>Last working day: {{ ff.last_working_date | date }}</div>
</div>
<h2>Settlement</h2>
<table>
  <tr><th>Earnings</th><th class="right">Amount</th><th>Recoveries</th><th class="right">Amount</th></tr>
  <tr><td>Salary for {{ ff.pending_salary_days }} day(s)</td><td class="right">{{ ff.pending_salary_amount | currency(2) }}</td>
      <td>Notice period</td><td class="right">{{ ff.notice_recovery | currency(2) }}</td></tr>
  <tr><td>Leave encashment ({{ ff.leave_encashment_days }} day(s))</td><td class="right">{{ ff.leave_encashment_amount | currency(2) }}</td>
      <td>Loan / advance</td><td class="right">{{ ff.loan_recovery | currency(2) }}</td></tr>
  <tr><td>Gratuity ({{ ff.gratuity_years }} year(s))</td><td class="right">{{ ff.gratuity_amount | currency(2) }}</td>
      <td>Other</td><td class="right">{{ ff.other_recovery | currency(2) }}</td></tr>
  <tr><td>Bonus</td><td class="right">{{ ff.bonus_amount | currency(2) }}</td><td></td><td></td></tr>
  <tr><th>Total earnings</th><th class="right">{{ ff.total_earnings | currency(2) }}</th><th>Total recoveries</th><th class="right">{{ ff.total_recoveries | currency(2) }}</th></tr>
</table>
<p><strong>Net payable: {{ ff.net | currency(2) }}</strong> ({{ ff.net | words }})</p>
<div class="sign"><div>Employee</div><div>Finance</div><div>HR</div></div>
</div>`,
  LIFECYCLE: `<div class="pf">
<h1>{% if process.kind == "ONBOARDING" %}Onboarding{% else %}Exit{% endif %} Checklist</h1>
<div class="muted">{{ employee.name }} ({{ employee.code }}) · {% if process.kind == "ONBOARDING" %}Joining {{ process.date | date }}{% else %}Last working day {{ process.date | date }}{% endif %} · {{ process.done }}/{{ process.total }} done</div>
<table>
  <tr><th>#</th><th>Activity</th><th>Owner</th><th>Due</th><th>Status</th></tr>
  {% for t in process.tasks %}
  <tr><td>{{ loop.index }}</td><td>{{ t.title }}</td><td>{{ t.owner }}</td><td>{{ t.due | date }}</td><td>{% if t.status == "DONE" %}✔ Done{% elif t.status == "SKIPPED" %}Skipped{% else %}Pending{% endif %}</td></tr>
  {% endfor %}
</table>
{% if process.exit_interview %}<h2>Exit interview</h2><p>Reason for leaving: {{ process.exit_interview.reason }}{% if process.exit_interview.rating %} · Overall rating {{ process.exit_interview.rating }}/5{% endif %}</p>{% endif %}
<div class="sign"><div>Employee</div><div>HR</div></div>
</div>`,
  JOB_OFFER: `<div class="pf">
<div class="right muted">{{ offer.date | date }}</div>
<p>{{ offer.candidate_name }}{% if offer.candidate_email %}<br><span class="muted">{{ offer.candidate_email }}</span>{% endif %}</p>
<h1>Offer of Employment</h1>
<p>Dear {{ offer.candidate_name }},</p>
<p>We are pleased to offer you the position of <strong>{{ offer.designation }}</strong>{% if offer.department %} in our {{ offer.department }} team{% endif %} at {{ company.name }}{% if offer.location %}, {{ offer.location }}{% endif %}. We would like you to join us on <strong>{{ offer.joining_date | date("DD MMMM YYYY") }}</strong>.</p>
<p>Your annual cost to company will be <strong>{{ offer.annual_ctc | currency }}</strong> ({{ offer.annual_ctc | words }}).</p>
{% if salary_breakup %}
<h2>Salary breakup</h2>
<table>
  <tr><th>Component</th><th class="right">Monthly</th><th class="right">Annual</th></tr>
  {% for row in salary_breakup %}<tr><td>{{ row.component }}</td><td class="right">{{ row.monthly | currency }}</td><td class="right">{{ row.annual | currency }}</td></tr>{% endfor %}
  <tr><th>Total</th><th class="right">{{ salary_breakup | sum("monthly") | currency }}</th><th class="right">{{ salary_breakup | sum("annual") | currency }}</th></tr>
</table>
{% endif %}
{% if terms %}
<h2>Terms of this offer</h2>
<ol>{% for t in terms %}<li><strong>{{ t.title }}</strong>{% if t.description %}: {{ t.description | nl2br }}{% endif %}</li>{% endfor %}</ol>
{% endif %}
{% if offer.valid_until %}<p>This offer is valid until {{ offer.valid_until | date("DD MMMM YYYY") }}.</p>{% endif %}
<p>We look forward to welcoming you.</p>
<div class="sign"><div>{{ offer.signatory | default("Authorised Signatory") }}<br><span class="muted">{{ company.name }}</span></div><div>Accepted by {{ offer.candidate_name }}</div></div>
</div>`,
};

let ready: Promise<void> | null = null;
function ensureSchema(): Promise<void> {
  if (!ready) {
    ready = pool
      .query(`CREATE TABLE IF NOT EXISTS print_formats (
        id VARCHAR(36) PRIMARY KEY, company_id VARCHAR(36) NULL, record_type VARCHAR(30) NOT NULL, html MEDIUMTEXT NOT NULL,
        updated_by VARCHAR(36) NULL, updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        UNIQUE KEY uq_print_format (company_id, record_type)) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
      .then(() => undefined)
      .catch((e) => {
        ready = null;
        throw e;
      });
  }
  return ready;
}

export async function formatFor(companyId: string | null, type: RecordType): Promise<{ html: string; custom: boolean }> {
  await ensureSchema();
  const [r]: any = await pool.query('SELECT html FROM print_formats WHERE company_id <=> ? AND record_type = ?', [companyId, type]);
  return r[0] ? { html: r[0].html, custom: true } : { html: DEFAULT_FORMATS[type], custom: false };
}

/** Company header or image letterhead around a rendered body, as a complete printable page. */
/** One body = one sheet; pass several bodies for a combined print (each on its own letterhead sheet). */
export async function wrapWithLetterhead(companyId: string | null, title: string, body: string | string[], opts: { autoPrint?: boolean } = {}): Promise<string> {
  const bodies = Array.isArray(body) ? body : [body];
  const [c]: any = await pool.query('SELECT name, tagline, registered_address, address, city, state, phone, email, website, logo_url, logo_path FROM companies WHERE id <=> ? LIMIT 1', [companyId]);
  const co = c[0] || {};
  let letterhead: { path: string; m: any } | null = null;
  try {
    const [lh]: any = await pool.query(
      `SELECT file_path, file_type, margins_json FROM company_letterheads WHERE company_id <=> ? AND is_active = 1 ORDER BY version DESC LIMIT 1`,
      [companyId]
    );
    if (lh[0] && /^(png|jpe?g|webp)$/i.test(String(lh[0].file_type))) {
      letterhead = { path: lh[0].file_path, m: JSON.parse(lh[0].margins_json || '{}') };
    }
  } catch {
    /* letterheads optional */
  }
  const esc = (v: any) => escapeHtml(String(v ?? ''));
  const logo = co.logo_url || co.logo_path;
  const header = letterhead
    ? ''
    : `<header style="display:flex;align-items:center;gap:14px;border-bottom:2px solid #171717;padding-bottom:10px;margin-bottom:18px">
        ${logo ? `<img src="${esc(logo)}" alt="" style="max-height:48px">` : ''}
        <div><div style="font-size:18px;font-weight:700">${esc(co.name || '')}</div>
        <div style="font-size:11px;color:#555">${esc([co.registered_address || co.address, co.city, co.state].filter(Boolean).join(', '))}${co.phone ? ` · ${esc(co.phone)}` : ''}${co.email ? ` · ${esc(co.email)}` : ''}</div></div>
      </header>`;
  const m = letterhead?.m || {};
  const pageCss = letterhead
    ? `@page { size: A4; margin: 0 } body { margin: 0 } .page { min-height: 297mm; box-sizing: border-box; padding: ${Number(m.top) || 30}mm ${Number(m.right) || 20}mm ${Number(m.bottom) || 30}mm ${Number(m.left) || 20}mm;
       background: url('${esc(letterhead.path)}') no-repeat top center / 210mm 297mm; -webkit-print-color-adjust: exact; print-color-adjust: exact }`
    : `@page { size: A4; margin: 16mm } body { margin: 0 } .page { padding: 0 }`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>${pageCss} body { font-family: Inter, 'Segoe UI', Arial, sans-serif; color: #171717 } @media screen { body { background:#eee } .page { background-color:#fff; max-width:210mm; margin:16px auto; padding:${letterhead ? '' : '16mm'}; box-shadow:0 1px 4px rgba(0,0,0,.15) } }</style>
${STYLE}<style>.page + .page { page-break-before: always; break-before: page }</style></head><body>${bodies.map((b) => `<div class="page">${header}${b}</div>`).join('')}${opts.autoPrint ? '<script>window.addEventListener("load",function(){setTimeout(function(){window.print()},300)})</script>' : ''}</body></html>`;
}

/* ---------------- Data loaders (with access control) ---------------- */

type Loaded = { companyId: string | null; ownerId: string | null; title: string; data: Record<string, any> };
const iso = (v: any) => (v instanceof Date ? v.toISOString().slice(0, 10) : v ? String(v).slice(0, 10) : '');

async function employeeInfo(userId: string) {
  const [r]: any = await pool.query(
    `SELECT u.id, u.full_name AS name, u.employee_id AS code, u.company_id AS companyId, ep.department_name AS department, ep.designation, ep.joining_date AS joiningDate
     FROM users u LEFT JOIN employee_profiles ep ON ep.user_id = u.id WHERE u.id = ?`,
    [userId]
  );
  return r[0] ? { ...r[0], joiningDate: iso(r[0].joiningDate) } : null;
}

const LOADERS: Record<RecordType, (id: string) => Promise<Loaded | null>> = {
  async LEAVE_APPLICATION(id) {
    const [r]: any = await pool.query('SELECT * FROM leave_requests WHERE id = ?', [id]);
    const l = r[0];
    if (!l) return null;
    const emp = await employeeInfo(l.user_id);
    let typeName = l.leave_type;
    try {
      const [t]: any = await pool.query('SELECT name FROM leave_types WHERE company_id <=> ? AND code = ? LIMIT 1', [l.company_id ?? emp?.companyId ?? null, String(l.leave_type).toUpperCase()]);
      if (t[0]) typeName = `${t[0].name} (${String(l.leave_type).toUpperCase()})`;
    } catch {
      /* leave types optional */
    }
    return {
      companyId: l.company_id ?? emp?.companyId ?? null,
      ownerId: l.user_id,
      title: `Leave application ${emp?.name || ''}`,
      data: {
        ref: String(l.id).slice(0, 8).toUpperCase(),
        applied_on: iso(l.created_at),
        employee: emp || {},
        leave: { type: typeName, from: iso(l.start_date), to: iso(l.end_date), days: Number(l.days_count), half_day: !!l.half_day, status: l.status, reason: l.reason, balance_after: null },
      },
    };
  },
  async EXPENSE_CLAIM(id) {
    const [r]: any = await pool.query('SELECT * FROM expense_claims WHERE id = ?', [id]);
    const c = r[0];
    if (!c) return null;
    const [lines]: any = await pool.query('SELECT * FROM expense_claim_lines WHERE claim_id = ? ORDER BY line_no', [id]);
    const emp = await employeeInfo(c.user_id);
    return {
      companyId: c.company_id,
      ownerId: c.user_id,
      title: `Expense claim ${c.title}`,
      data: {
        employee: emp || {},
        claim: {
          title: c.title, created: iso(c.created_at), status: c.status, total_claimed: Number(c.total_claimed),
          total_sanctioned: c.total_sanctioned === null ? null : Number(c.total_sanctioned), advance_adjusted: Number(c.advance_adjusted),
          payable: c.payable === null ? null : Number(c.payable),
          lines: lines.map((l: any) => ({ date: l.expense_date, type: l.expense_type, description: l.description, amount: Number(l.amount), sanctioned: l.sanctioned_amount === null ? null : Number(l.sanctioned_amount) })),
        },
      },
    };
  },
  async FULL_AND_FINAL(id) {
    let f: any;
    try {
      const [r]: any = await pool.query('SELECT * FROM ff_settlements WHERE id = ?', [id]);
      f = r[0];
    } catch {
      return null;
    }
    if (!f) return null;
    const emp = await employeeInfo(f.employee_id);
    const n = (v: any) => Number(v) || 0;
    return {
      companyId: emp?.companyId ?? null,
      ownerId: f.employee_id,
      title: `Full & Final ${f.employee_name}`,
      data: {
        employee: emp || {},
        ff: {
          employee_name: f.employee_name, employee_code: f.employee_code, joining_date: iso(f.joining_date), last_working_date: iso(f.last_working_date),
          status: f.settlement_status || 'DRAFT', created: iso(f.created_at), pending_salary_days: n(f.pending_salary_days), pending_salary_amount: n(f.pending_salary_amount),
          leave_encashment_days: n(f.leave_encashment_days), leave_encashment_amount: n(f.leave_encashment_amount), gratuity_years: n(f.gratuity_years),
          gratuity_amount: n(f.gratuity_amount), bonus_amount: n(f.bonus_amount), notice_recovery: n(f.notice_period_recovery_amount),
          loan_recovery: n(f.loan_balance_recovery_amount), other_recovery: n(f.other_recoveries_amount), total_earnings: n(f.total_earnings),
          total_recoveries: n(f.total_recoveries), net: n(f.net_settlement_amount),
        },
      },
    };
  },
  async LIFECYCLE(id) {
    const [r]: any = await pool.query('SELECT * FROM lifecycle_processes WHERE id = ?', [id]);
    const p = r[0];
    if (!p) return null;
    const [tasks]: any = await pool.query('SELECT * FROM lifecycle_tasks WHERE process_id = ? ORDER BY due_date', [id]);
    const emp = await employeeInfo(p.user_id);
    let exit: any = null;
    try {
      exit = p.exit_interview ? JSON.parse(p.exit_interview) : null;
    } catch {
      exit = null;
    }
    const done = tasks.filter((t: any) => t.status !== 'PENDING').length;
    return {
      companyId: p.company_id,
      ownerId: p.user_id,
      title: `${p.kind === 'ONBOARDING' ? 'Onboarding' : 'Exit'} checklist ${emp?.name || ''}`,
      data: {
        employee: emp || {},
        process: {
          kind: p.kind, date: p.anchor_date, done, total: tasks.length, exit_interview: exit,
          tasks: tasks.map((t: any) => ({ title: t.title, owner: t.owner_role, due: t.due_date, status: t.status })),
        },
      },
    };
  },
  async JOB_OFFER(id) {
    let o: any;
    try {
      const [r]: any = await pool.query('SELECT * FROM job_offers WHERE id = ?', [id]);
      o = r[0];
    } catch {
      return null;
    }
    if (!o) return null;
    const [c]: any = await pool.query('SELECT name FROM companies WHERE id <=> ? LIMIT 1', [o.company_id]);
    let terms: any[] = [];
    try {
      terms = JSON.parse(o.terms_json || '[]');
    } catch {
      terms = [];
    }
    const ctc = Number(o.annual_ctc) || 0;
    return {
      companyId: o.company_id,
      ownerId: null,
      title: `Offer letter ${o.candidate_name}`,
      data: {
        company: { name: c[0]?.name || '' },
        offer: {
          candidate_name: o.candidate_name, candidate_email: o.candidate_email, designation: o.designation, department: o.department, location: o.location,
          joining_date: o.joining_date, annual_ctc: ctc, date: iso(o.sent_at || o.created_at), valid_until: o.valid_until, signatory: o.signatory, status: o.status,
        },
        terms,
        salary_breakup: await salaryBreakup(o.company_id, null, ctc / 12),
      },
    };
  },
};

const SAMPLE: Record<RecordType, Record<string, any>> = {
  LEAVE_APPLICATION: { ref: 'A1B2C3D4', applied_on: '2026-12-01', employee: { name: 'Asha Rao', code: 'EMP014', department: 'Engineering', designation: 'Senior Engineer' }, leave: { type: 'CL', from: '2026-12-10', to: '2026-12-11', days: 2, half_day: false, status: 'APPROVED', reason: 'Family function', balance_after: null } },
  EXPENSE_CLAIM: { employee: { name: 'Asha Rao', code: 'EMP014' }, claim: { title: 'Mumbai client visit', created: '2026-11-28', status: 'APPROVED', total_claimed: 6500, total_sanctioned: 6100, advance_adjusted: 5000, payable: 1100, lines: [{ date: '2026-11-20', type: 'Travel', description: 'Train', amount: 4200, sanctioned: 4200 }, { date: '2026-11-21', type: 'Food & Meals', description: '', amount: 1400, sanctioned: 1000 }] } },
  FULL_AND_FINAL: { ff: { employee_name: 'Vikram Singh', employee_code: 'EMP004', joining_date: '2023-04-10', last_working_date: '2026-12-31', status: 'DRAFT', created: '2027-01-05', pending_salary_days: 31, pending_salary_amount: 61000, leave_encashment_days: 8, leave_encashment_amount: 10400, gratuity_years: 3, gratuity_amount: 0, bonus_amount: 5000, notice_recovery: 9000, loan_recovery: 0, other_recovery: 0, total_earnings: 76400, total_recoveries: 9000, net: 67400 } },
  LIFECYCLE: { employee: { name: 'Sneha Reddy', code: 'EMP007' }, process: { kind: 'ONBOARDING', date: '2026-12-07', done: 3, total: 4, exit_interview: null, tasks: [{ title: 'Collect documents', owner: 'HR', due: '2026-12-07', status: 'DONE' }, { title: 'Create e-mail account', owner: 'IT', due: '2026-12-07', status: 'DONE' }, { title: 'Hand over laptop', owner: 'IT', due: '2026-12-07', status: 'DONE' }, { title: '30-day check-in', owner: 'MANAGER', due: '2027-01-06', status: 'PENDING' }] } },
  JOB_OFFER: { company: { name: 'Your Company Pvt Ltd' }, offer: { candidate_name: 'Kavya Nair', candidate_email: 'kavya@example.com', designation: 'Product Designer', department: 'Design', location: 'Pune', joining_date: '2027-01-04', annual_ctc: 960000, date: '2026-12-01', valid_until: '2026-12-10', signatory: 'Priya Sharma, Head of HR' }, terms: [{ title: 'Probation', description: 'Six months from the joining date.' }, { title: 'Notice period', description: 'Sixty days after confirmation.' }], salary_breakup: [{ component: 'Basic', monthly: 40000, annual: 480000 }, { component: 'House Rent Allowance', monthly: 16000, annual: 192000 }, { component: 'Special Allowance', monthly: 24000, annual: 288000 }] },
};

/** Render a record with its company's print format on the letterhead (used by public pages such as job offers). */
export async function renderRecordPage(type: RecordType, id: string): Promise<{ page: string; companyId: string | null; ownerId: string | null } | null> {
  const rec = await LOADERS[type](id);
  if (!rec) return null;
  const fmt = await formatFor(rec.companyId, type);
  let body: string;
  try {
    body = renderTemplate(fmt.html, rec.data);
  } catch {
    body = renderTemplate(DEFAULT_FORMATS[type], rec.data);
  }
  return { page: await wrapWithLetterhead(rec.companyId, rec.title, body), companyId: rec.companyId, ownerId: rec.ownerId };
}

/* ---------------- Routes ---------------- */

export const printRouter = Router();
const bad = (res: Response, msg: string, status = 400) => res.status(status).json({ success: false, error: { code: 'PRINT', message: msg } });
const typeOf = (v: any): RecordType | null => (Object.keys(RECORD_TYPES).includes(String(v).toUpperCase()) ? (String(v).toUpperCase() as RecordType) : null);

printRouter.get('/formats', requireHr, async (req: AuthRequest, res) => {
  const companyId = getTenantId(req as any);
  const out = [];
  for (const [type, label] of Object.entries(RECORD_TYPES)) {
    const f = await formatFor(companyId, type as RecordType);
    out.push({ recordType: type, label, html: f.html, custom: f.custom, defaultHtml: DEFAULT_FORMATS[type as RecordType] });
  }
  res.json({ success: true, data: out });
});

printRouter.put('/formats/:recordType', requireRole(['admin']), async (req: AuthRequest, res) => {
  const type = typeOf(req.params.recordType);
  if (!type) return bad(res, 'Unknown record type.');
  const html = String(req.body?.html ?? '');
  const companyId = getTenantId(req as any);
  await ensureSchema();
  if (!html.trim()) {
    await pool.query('DELETE FROM print_formats WHERE company_id <=> ? AND record_type = ?', [companyId, type]);
    return res.json({ success: true, data: { custom: false } });
  }
  const err = validateTemplate(html);
  if (err) return bad(res, `Print format has a mistake: ${err}`);
  await pool.query(
    `INSERT INTO print_formats (id, company_id, record_type, html, updated_by) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE html = VALUES(html), updated_by = VALUES(updated_by)`,
    [uuidv4(), companyId, type, html, req.user!.id]
  );
  res.json({ success: true, data: { custom: true } });
});

printRouter.post('/preview', requireHr, async (req: AuthRequest, res) => {
  const type = typeOf(req.body?.recordType);
  if (!type) return bad(res, 'Unknown record type.');
  const html = String(req.body?.html ?? DEFAULT_FORMATS[type]);
  const err = validateTemplate(html);
  if (err) return bad(res, err);
  try {
    const page = await wrapWithLetterhead(getTenantId(req as any), `${RECORD_TYPES[type]} (sample)`, renderTemplate(html, SAMPLE[type]));
    res.type('html').send(page);
  } catch (e: any) {
    bad(res, e.message);
  }
});

printRouter.get('/:recordType/:id', async (req: AuthRequest, res) => {
  const type = typeOf(req.params.recordType);
  if (!type) return bad(res, 'Unknown record type.');
  const rec = await LOADERS[type](req.params.id);
  if (!rec) return bad(res, 'Record not found.', 404);
  const hrOfCompany = isHr(req) && (rec.companyId === getTenantId(req as any) || (req.isSuperAdmin && !(req as any).tenantId));
  if (!hrOfCompany && rec.ownerId !== req.user!.id) return bad(res, 'Record not found.', 404);
  const fmt = await formatFor(rec.companyId, type);
  let body: string;
  try {
    body = renderTemplate(fmt.html, rec.data);
  } catch {
    body = renderTemplate(DEFAULT_FORMATS[type], rec.data); // a broken custom format never blocks printing
  }
  res.type('html').send(await wrapWithLetterhead(rec.companyId, rec.title, body, { autoPrint: req.query.print === '1' }));
});
